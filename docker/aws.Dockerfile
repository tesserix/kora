# syntax=docker/dockerfile:1.18
ARG ROAMIE_API_IMAGE
FROM public.ecr.aws/awsguru/aws-lambda-adapter@sha256:46d6625e68cbbdd2efab4a20245977664513f13ffef47915b000d431adcea0b4 AS adapter
FROM ${ROAMIE_API_IMAGE} AS binary
# Talk turns require ffmpeg for bounded decoding and MP3 normalization.
FROM python:3.13-slim-trixie@sha256:608ead88b4be5e5f73e861b3fc7cc07076c9565a907051140a252e4d7be36534 AS python-base

FROM python-base AS media
RUN apt-get update && apt-get upgrade -y \
    && apt-get install --no-install-recommends -y libstdc++6 libbrotli1 ffmpeg espeak-ng poppler-utils tesseract-ocr tesseract-ocr-osd tesseract-ocr-ara tesseract-ocr-ben tesseract-ocr-deu tesseract-ocr-ell tesseract-ocr-eng tesseract-ocr-spa tesseract-ocr-fas tesseract-ocr-fil tesseract-ocr-fra tesseract-ocr-heb tesseract-ocr-hin tesseract-ocr-ind tesseract-ocr-ita tesseract-ocr-jpn tesseract-ocr-khm tesseract-ocr-kor tesseract-ocr-lao tesseract-ocr-mar tesseract-ocr-msa tesseract-ocr-mya tesseract-ocr-nep tesseract-ocr-nld tesseract-ocr-ori tesseract-ocr-pol tesseract-ocr-por tesseract-ocr-rus tesseract-ocr-sin tesseract-ocr-swe tesseract-ocr-swa tesseract-ocr-tam tesseract-ocr-tha tesseract-ocr-tur tesseract-ocr-ukr tesseract-ocr-urd tesseract-ocr-vie tesseract-ocr-chi-sim \
    && rm -rf /var/lib/apt/lists/*
RUN ffmpeg -version >/dev/null && ffmpeg -loglevel error -f lavfi -i anullsrc=r=16000:cl=mono -t 0.1 -c:a libmp3lame -f mp3 - >/dev/null
COPY --chmod=644 services/api/local_media.py /app/local_media.py
RUN printf 'hello' | python -I /app/local_media.py speech hi female >/dev/null && tesseract --version && pdfinfo -v
COPY infra/aws/bootstrap/requirements.txt /tmp/requirements.txt
RUN python -m pip install --no-cache-dir --require-hashes -r /tmp/requirements.txt \
    && python -m pip uninstall -y pip && rm /tmp/requirements.txt

FROM python-base AS photo-dependencies
COPY services/photo_ocr/requirements.txt /tmp/photo.txt
# OCR does not use ImageMath. Exclude it until Pillow ships a fix for CVE-2026-137940.
RUN python -m pip install --no-cache-dir --no-compile --only-binary=:all: --require-hashes --target=/photo -r /tmp/photo.txt \
    && rm /photo/PIL/ImageMath.py /photo/PIL/_imagingmath*.so

FROM media AS photo-ocr
COPY --from=photo-dependencies /photo/ /usr/local/lib/python3.13/site-packages/
RUN python -I -c "from PIL import __version__, features; assert __version__ == '13.0.0' and features.check('webp')"
RUN python -I -c "from importlib.util import find_spec; assert find_spec('PIL._imagingmath') is None and find_spec('PIL.ImageMath') is None"
WORKDIR /app
COPY services/photo_ocr/decode_photo.py /app/decode_photo.py
COPY services/photo_ocr/worker.py /app/worker.py
ENV PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/python", "/app/worker.py"]

FROM media AS production
COPY --from=binary /app/roamie-api /app/roamie-api
COPY --from=adapter /lambda-adapter /opt/extensions/lambda-adapter
COPY infra/aws/bootstrap/src/roamie_aws_bootstrap /app/roamie_aws_bootstrap
COPY docker/certs/rds-ap-south-1-bundle.pem /app/rds-ca.pem
RUN chmod -R a+rX /app/roamie_aws_bootstrap && chmod a+r /app/rds-ca.pem
ENV PYTHONPATH=/app PYTHONDONTWRITEBYTECODE=1 AWS_LWA_PORT=8080 AWS_LWA_READINESS_CHECK_PATH=/healthz AWS_LWA_ASYNC_INIT=true
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/python", "-m", "roamie_aws_bootstrap"]

FROM production AS production-smoke
ENTRYPOINT ["/app/roamie-api"]


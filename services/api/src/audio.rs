use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use ort::{session::Session, value::Tensor};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::Semaphore;

use crate::error::{Error, Result};

const MAX_ENCODED_BYTES: usize = 2 * 1024 * 1024;
const MAX_PCM_BYTES: usize = 60 * 16000 * 2;
const DECODE_TIMEOUT: Duration = Duration::from_secs(16);

#[derive(Default)]
struct SessionPool(std::sync::Mutex<Vec<Session>>);

impl SessionPool {
    fn detect(&self, samples: &[i16]) -> Result<bool> {
        let take = self
            .0
            .lock()
            .map_err(|_| Error::Unavailable("Speech detection"))?
            .pop();
        let mut session = match take {
            Some(s) => s,
            None => new_session()?,
        };
        // Only model weights and execution buffers survive. State and context
        // are initialized inside detect_frames on every utterance.
        let detected = detect_frames(&mut session, samples)?;
        if let Ok(mut idle) = self.0.lock() {
            if idle.len() < 2 {
                idle.push(session);
            }
        }
        Ok(detected)
    }
}

// Wire format: one bounded JSON metadata line followed by a gzip member
// containing the canonical 16 kHz mono WAV emitted by both native clients.
fn unpack(packet: &[u8]) -> Result<(crate::talk::TurnRequest, Vec<i16>)> {
    use std::io::Read;
    let end = packet
        .iter()
        .take(1024)
        .position(|b| *b == b'\n')
        .ok_or_else(invalid_audio)?;
    let request: crate::talk::TurnRequest =
        serde_json::from_slice(&packet[..end]).map_err(|_| invalid_audio())?;
    if request.audio.is_some() || request.text.is_some() || !request.history.is_empty() {
        return Err(invalid_audio());
    }
    let mut decoder = flate2::bufread::GzDecoder::new(&packet[end + 1..]);
    let mut wav = Vec::new();
    decoder
        .by_ref()
        .take((MAX_PCM_BYTES + 45) as u64)
        .read_to_end(&mut wav)
        .map_err(|_| invalid_audio())?;
    if !decoder.into_inner().is_empty() {
        return Err(invalid_audio());
    }
    Ok((request, native_pcm(&wav).ok_or_else(invalid_audio)?))
}

pub struct Gate {
    sessions: Arc<SessionPool>,
    slots: Arc<Semaphore>,
}

impl Gate {
    pub fn new() -> Self {
        Self {
            slots: Arc::new(Semaphore::new(2)),
            sessions: Arc::default(),
        }
    }

    pub async fn binary(&self, packet: axum::body::Bytes) -> Result<crate::talk::TurnRequest> {
        let slot = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| Error::Busy)?;
        let (mut req, samples) = tokio::task::spawn_blocking(move || unpack(&packet))
            .await
            .map_err(|_| invalid_audio())??;
        let mut audio = crate::talk::Audio {
            data: String::new(),
            mime_type: String::new(),
        };
        self.validate(&mut audio, true, slot, samples).await?;
        req.audio = Some(audio);
        Ok(req)
    }

    pub async fn verify(&self, audio: &mut crate::talk::Audio, platform: bool) -> Result<()> {
        if audio.data.len() > MAX_ENCODED_BYTES * 4 / 3 + 4 {
            return Err(invalid_audio());
        }
        let data = base64::engine::general_purpose::STANDARD
            .decode(&audio.data)
            .map_err(|_| invalid_audio())?;
        if data.is_empty() || data.len() > MAX_ENCODED_BYTES {
            return Err(invalid_audio());
        }
        let slot = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| Error::Unavailable("Speech detection"))?;
        let samples = decode_with_timeout(decode(data)).await?;
        self.validate(audio, platform, slot, samples).await
    }
    async fn validate(
        &self,
        audio: &mut crate::talk::Audio,
        platform: bool,
        slot: tokio::sync::OwnedSemaphorePermit,
        samples: Vec<i16>,
    ) -> Result<()> {
        let sessions = self.sessions.clone();
        let (_slot, samples) = tokio::task::spawn_blocking(move || {
            if !sessions.detect(&samples)? {
                return Err(Error::NoSpeech);
            }
            Ok((slot, samples))
        })
        .await
        .map_err(|_| Error::Unavailable("Speech detection"))??;
        if platform {
            // Encode only the validated mono samples, never the original file or metadata.
            let pcm = samples.into_iter().flat_map(i16::to_le_bytes).collect();
            let mp3 = tokio::time::timeout(
                Duration::from_secs(10),
                transcode(
                    pcm,
                    &[
                        "-nostdin",
                        "-loglevel",
                        "error",
                        "-f",
                        "s16le",
                        "-ar",
                        "16000",
                        "-ac",
                        "1",
                        "-i",
                        "pipe:0",
                        "-codec:a",
                        "libmp3lame",
                        "-b:a",
                        "32k",
                        "-f",
                        "mp3",
                        "pipe:1",
                    ],
                    270_000,
                ),
            )
            .await
            .map_err(|_| Error::Unavailable("Speech encoding"))??;
            audio.data = base64::engine::general_purpose::STANDARD.encode(mp3);
            audio.mime_type = "audio/mpeg".into();
        }
        Ok(())
    }
}

impl Gate {
    pub fn warm(&self) -> Result<()> {
        self.sessions.detect(&[0; 1536]).map(|_| ())
    }
}

fn invalid_audio() -> Error {
    Error::Invalid("Use a valid audio recording shorter than one minute.".into())
}

async fn decode_with_timeout(
    decoder: impl std::future::Future<Output = Result<Vec<i16>>>,
) -> Result<Vec<i16>> {
    tokio::time::timeout(DECODE_TIMEOUT, decoder)
        .await
        .map_err(|_| {
            tracing::warn!(
                timeout_seconds = DECODE_TIMEOUT.as_secs(),
                "audio decoding timed out"
            );
            Error::Unavailable("Speech detection")
        })?
}

// KoraCapture already writes mono 16 kHz signed 16-bit PCM on both platforms.
// Only this exact layout can skip the external decoder. VAD and MP3 encoding still run.
fn native_pcm(data: &[u8]) -> Option<Vec<i16>> {
    let pcm = data.get(44..)?;
    if pcm.is_empty()
        || pcm.len() > MAX_PCM_BYTES
        || pcm.len() % 2 != 0
        || &data[..4] != b"RIFF"
        || data[4..8] != ((data.len() - 8) as u32).to_le_bytes()
        || &data[8..20] != b"WAVEfmt \x10\0\0\0"
        || data[20..24] != [1, 0, 1, 0]
        || data[24..28] != 16000_u32.to_le_bytes()
        || data[28..32] != 32000_u32.to_le_bytes()
        || data[32..36] != [2, 0, 16, 0]
        || &data[36..40] != b"data"
        || data[40..44] != (pcm.len() as u32).to_le_bytes()
    {
        return None;
    }
    Some(samples_from_pcm(pcm))
}

fn samples_from_pcm(bytes: &[u8]) -> Vec<i16> {
    bytes
        .chunks_exact(2)
        .map(|v| i16::from_le_bytes([v[0], v[1]]))
        .collect()
}

async fn decode(data: Vec<u8>) -> Result<Vec<i16>> {
    if let Some(samples) = native_pcm(&data) {
        return Ok(samples);
    }
    let bytes = transcode(
        data,
        &[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "1",
            "-protocol_whitelist",
            "pipe",
            "-i",
            "pipe:0",
            "-vn",
            "-sn",
            "-dn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-t",
            "61",
            "-f",
            "s16le",
            "pipe:1",
        ],
        MAX_PCM_BYTES,
    )
    .await?;
    if bytes.len() % 2 != 0 {
        return Err(invalid_audio());
    }
    Ok(samples_from_pcm(&bytes))
}

async fn transcode(data: Vec<u8>, args: &[&str], limit: usize) -> Result<Vec<u8>> {
    let mut child = Command::new("ffmpeg")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| Error::Unavailable("Speech detection"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or(Error::Unavailable("Speech detection"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or(Error::Unavailable("Speech detection"))?;
    let write = async {
        stdin.write_all(&data).await.map_err(|_| invalid_audio())?;
        drop(stdin);
        Ok::<_, Error>(())
    };
    let read = async {
        let mut bytes = Vec::new();
        stdout
            .take((limit + 2) as u64)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| invalid_audio())?;
        if bytes.len() > limit {
            return Err(invalid_audio());
        }
        Ok::<_, Error>(bytes)
    };
    let (_, bytes) = tokio::try_join!(write, read)?;
    let status = child.wait().await.map_err(|_| invalid_audio())?;
    if !status.success() || bytes.is_empty() {
        return Err(invalid_audio());
    }
    Ok(bytes)
}

fn new_session() -> Result<Session> {
    let unavailable = |_| Error::Unavailable("Speech detection");
    Session::builder()
        .map_err(unavailable)?
        .with_intra_threads(1)
        .map_err(unavailable)?
        .with_inter_threads(1)
        .map_err(unavailable)?
        .commit_from_memory(include_bytes!("../models/silero-vad-v6.2.onnx"))
        .map_err(unavailable)
}
fn detect_frames(session: &mut Session, samples: &[i16]) -> Result<bool> {
    let unavailable = |_| Error::Unavailable("Speech detection");
    let mut state = vec![0_f32; 256];
    let mut context = vec![0_f32; 64];
    let mut consecutive = 0;
    for frame in samples.chunks(512) {
        let mut input = context.clone();
        input.extend(frame.iter().map(|sample| *sample as f32 / 32768.0));
        input.resize(576, 0.0);
        context.copy_from_slice(&input[512..576]);
        let outputs = session.run(ort::inputs![
            "input" => Tensor::from_array(([1, 576], input)).map_err(unavailable)?,
            "state" => Tensor::from_array(([2, 1, 128], state)).map_err(unavailable)?,
            "sr" => Tensor::from_array((Vec::<usize>::new(), vec![16000_i64])).map_err(unavailable)?,
        ]).map_err(unavailable)?;
        let (_, next_state) = outputs
            .get("stateN")
            .ok_or(Error::Unavailable("Speech detection"))?
            .try_extract_tensor::<f32>()
            .map_err(unavailable)?;
        state = next_state.to_vec();
        let (_, probability) = outputs
            .get("output")
            .ok_or(Error::Unavailable("Speech detection"))?
            .try_extract_tensor::<f32>()
            .map_err(unavailable)?;
        if probability.first().copied().unwrap_or(0.0) >= 0.5 {
            consecutive += 1;
            if consecutive >= 3 {
                return Ok(true);
            }
        } else {
            consecutive = 0;
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_pcm_is_limited_to_exact_native_wav_layout() {
        let mut file = b"RIFF\x28\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x04\0\0\0\x01\0\xff\xff".to_vec();
        assert_eq!(native_pcm(&file), Some(vec![1, -1]));
        for index in 0..44 {
            file[index] ^= 1;
            assert!(native_pcm(&file).is_none());
            file[index] ^= 1;
        }
        assert!(native_pcm(&file[..43]).is_none());
        file.push(0);
        assert!(native_pcm(&file).is_none());
    }

    #[tokio::test]
    #[cfg(media_tests)]
    async fn mobile_recordings_become_bounded_mp3_for_vertex() {
        for data in [
            include_bytes!("../testdata/speech-en.m4a").as_slice(),
            include_bytes!("../testdata/speech-hi.m4a").as_slice(),
        ] {
            let mut audio = crate::talk::Audio {
                mime_type: "audio/mp4".into(),
                data: base64::engine::general_purpose::STANDARD.encode(data),
            };
            Gate::new().verify(&mut audio, true).await.unwrap();
            assert!(audio.data.starts_with("SUQz") && audio.data.len() < 360_001);
            assert_eq!(audio.mime_type, "audio/mpeg");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn slow_decoder_finishes_instead_of_interrupting_a_conversation() {
        let samples = decode_with_timeout(async {
            tokio::time::sleep(Duration::from_secs(13)).await;
            Ok(vec![120, -120])
        })
        .await
        .expect("valid decoded speech");
        assert_eq!(samples, vec![120, -120]);
    }

    #[tokio::test(start_paused = true)]
    async fn stalled_decoder_is_cancelled_after_sixteen_seconds() {
        let started = tokio::time::Instant::now();
        let result = decode_with_timeout(std::future::pending()).await;
        assert!(matches!(
            result,
            Err(Error::Unavailable("Speech detection"))
        ));
        assert_eq!(started.elapsed(), Duration::from_secs(16));
    }

    #[tokio::test]
    async fn invalid_audio_is_rejected_without_waiting_for_the_deadline() {
        let result = decode_with_timeout(std::future::ready(Err(invalid_audio()))).await;
        assert!(matches!(result, Err(Error::Invalid(_))));
    }
}

#[cfg(test)]
mod warm_tests {
    use super::*;
    #[test]
    fn silence_stays_silent_across_reused_sessions() {
        let pool = SessionPool::default();
        for _ in 0..3 {
            assert!(!pool.detect(&[0; 2048]).unwrap());
            assert_eq!(pool.0.lock().unwrap().len(), 1);
        }
    }
}

#[cfg(test)]
mod transport_tests {
    use super::*;
    use std::io::Write;
    fn packet(raw: &[u8]) -> Vec<u8> {
        let mut body = br#"{"mine":"en","partner":"hi"}"#.to_vec();
        body.push(b'\n');
        let mut gz = flate2::write::GzEncoder::new(body, flate2::Compression::fast());
        gz.write_all(raw).unwrap();
        gz.finish().unwrap()
    }
    #[test]
    fn binary_turn_accepts_only_bounded_native_wav() {
        let file = b"RIFF\x28\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x04\0\0\0\x01\0\xff\xff";
        let mut body = packet(file);
        assert_eq!(unpack(&body).unwrap().1, [1, -1]);
        body.pop();
        assert!(unpack(&body).is_err());
        assert!(unpack(&packet(b"invalid")).is_err());
        assert!(unpack(&packet(&vec![0; MAX_PCM_BYTES + 45])).is_err());
        assert!(unpack(&[1; 4096]).is_err());
    }
}

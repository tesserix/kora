"""Configure the dev Swagger policy and create its signing key without reading it."""

import argparse
import base64
import json
import secrets
import sys

import boto3

PREFIX = "/kora/development/auth/swagger/"


def configure(session, emails):
    if (
        not isinstance(emails, list)
        or len(emails) != 2
        or not all(
            isinstance(email, str)
            and email.isascii()
            and "@" in email
            and len(email) <= 254
            and not any(char.isspace() for char in email)
            for email in emails
        )
    ):
        raise ValueError("Swagger requires exactly two valid approved addresses")
    approved = sorted({email.lower() for email in emails})
    if len(approved) != 2:
        raise ValueError("Swagger addresses must be distinct")
    if session.client("sts").get_caller_identity()["Account"] != "737498657979":
        raise ValueError("Swagger configuration belongs only to the AWS dev account")
    ssm = session.client("ssm")
    try:
        parameter = ssm.get_parameter(Name=PREFIX + "session-key", WithDecryption=False)
        if parameter["Parameter"]["Type"] != "SecureString":
            raise ValueError("Existing Swagger signing key must be a SecureString")
    except ssm.exceptions.ParameterNotFound:
        value = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("=")
        try:
            ssm.put_parameter(
                Name=PREFIX + "session-key",
                Type="SecureString",
                Value=value,
                Overwrite=False,
            )
        except ssm.exceptions.ParameterAlreadyExists:
            raise ValueError(
                "Signing key changed concurrently; rerun without replacing it"
            ) from None
    ssm.put_parameter(
        Name=PREFIX + "allowed-emails",
        Type="SecureString",
        Value=json.dumps(approved, separators=(",", ":")),
        Overwrite=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="tesserix-development")
    args = parser.parse_args()
    try:
        configure(
            boto3.Session(profile_name=args.profile, region_name="ap-south-1"),
            json.load(sys.stdin),
        )
    except Exception as error:
        raise SystemExit(
            f"Swagger configuration failed ({type(error).__name__}); no secret values displayed"
        ) from None
    print(
        "Configured the two-account Swagger policy; signing key retained or created without decryption"
    )

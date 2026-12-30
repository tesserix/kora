terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.28" }
  }
  # Partial configuration: `terraform init -backend-config=<environment>.s3.tfbackend`.
  backend "s3" {}
}

provider "aws" {
  region              = var.region
  allowed_account_ids = [var.account_id]
  default_tags { tags = { product = var.environment == "production" ? "roamie" : "kora", environment = var.environment, managed-by = "terraform", component = "identity" } }
}

data "aws_caller_identity" "current" {
  lifecycle {
    precondition {
      condition = var.environment != "production" || (
        var.account_id == "838547582458" && var.region == "ap-south-1" &&
        var.api_origin == "https://roamie-api.tesserix.app" && var.google_enabled && (var.apple_enabled || var.google_preview)
      )
      error_message = "Use the production Mumbai account and API with Google and Apple or explicit Google preview."
    }
    postcondition {
      condition     = self.account_id == var.account_id
      error_message = "Kora identity must be applied only in the account named for this environment."
    }
  }
}

variable "environment" {
  type    = string
  default = "development"
  validation {
    condition     = contains(["development", "production"], var.environment)
    error_message = "environment must be development or production."
  }
}

variable "account_id" {
  type    = string
  default = "737498657979"
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id must be a 12-digit AWS account ID."
  }
}

variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "api_origin" {
  type        = string
  default     = "https://dev-kora-api.tesserix.app"
  description = "HTTPS origin of the Kora API; development Swagger callbacks live under it."
  validation {
    condition     = can(regex("^https://[a-z0-9.-]+$", var.api_origin))
    error_message = "api_origin must be an HTTPS origin without a path."
  }
}

variable "google_enabled" {
  type    = bool
  default = true
}

variable "google_preview" {
  type        = bool
  default     = false
  description = "Permit Google-only production preview before Apple enrollment."
}

variable "apple_enabled" {
  type        = bool
  default     = true
  description = "Sign in with Apple. Production requires it."
}

variable "refresh_token_days" {
  type    = number
  default = 7
  validation {
    condition     = var.refresh_token_days >= 1 && var.refresh_token_days <= 90
    error_message = "refresh_token_days must be between 1 and 90."
  }
}

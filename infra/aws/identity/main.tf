locals {
  origin      = var.api_origin
  development = var.environment == "development"
  # Production keeps its pre-rename name until its migration.
  product = var.environment == "production" ? "roamie" : "kora"
  domain  = "${local.product}-${var.environment}-${var.account_id}"
  ssm     = "/${local.product}/${var.environment}/auth"
  # Swagger sign-in exists only in development; production documentation has no browser client.
  callbacks = merge(
    local.development ? { browser = "${local.origin}/docs/oauth2-redirect.html" } : {},
    { ios = "kora:/auth/callback", android = "kora:/auth/callback" },
  )
  identity_providers = concat(
    local.development ? ["COGNITO"] : [],
    var.google_enabled ? ["Google"] : [],
    var.apple_enabled ? ["SignInWithApple"] : [],
  )
}

resource "aws_cognito_user_pool" "users" {
  name                     = "${local.product}-${var.environment}-users"
  user_pool_tier           = "LITE"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  deletion_protection      = "ACTIVE"
  admin_create_user_config { allow_admin_create_user_only = !local.development }
  mfa_configuration = "OPTIONAL"
  username_configuration { case_sensitive = false }
  software_token_mfa_configuration { enabled = true }
  user_attribute_update_settings { attributes_require_verification_before_update = ["email"] }
  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 7
  }
  lifecycle { prevent_destroy = true }
}

resource "aws_cognito_user_pool_domain" "login" {
  domain                = local.domain
  user_pool_id          = aws_cognito_user_pool.users.id
  managed_login_version = 1
}

data "aws_ssm_parameter" "google_id" {
  count           = var.google_enabled ? 1 : 0
  name            = "${local.ssm}/google/client-id"
  with_decryption = true
}
data "aws_ssm_parameter" "google_secret" {
  count           = var.google_enabled ? 1 : 0
  name            = "${local.ssm}/google/client-secret"
  with_decryption = true
}
resource "aws_cognito_identity_provider" "google" {
  count         = var.google_enabled ? 1 : 0
  user_pool_id  = aws_cognito_user_pool.users.id
  provider_name = "Google"
  provider_type = "Google"
  provider_details = {
    client_id        = data.aws_ssm_parameter.google_id[0].value
    client_secret    = data.aws_ssm_parameter.google_secret[0].value
    authorize_scopes = "openid email profile"
  }
  attribute_mapping = { email = "email", email_verified = "email_verified", name = "name", picture = "picture", username = "sub" }
  lifecycle {
    # Cognito discovers these Google endpoints; they are not credential changes.
    ignore_changes = [
      provider_details["attributes_url"], provider_details["attributes_url_add_attributes"],
      provider_details["authorize_url"], provider_details["oidc_issuer"],
      provider_details["token_request_method"], provider_details["token_url"],
    ]
  }
}

data "aws_ssm_parameter" "apple" {
  for_each        = var.apple_enabled ? toset(["services-id", "team-id", "key-id", "private-key"]) : toset([])
  name            = "${local.ssm}/apple/${each.key}"
  with_decryption = true
}
resource "aws_cognito_identity_provider" "apple" {
  count         = var.apple_enabled ? 1 : 0
  user_pool_id  = aws_cognito_user_pool.users.id
  provider_name = "SignInWithApple"
  provider_type = "SignInWithApple"
  provider_details = {
    client_id        = data.aws_ssm_parameter.apple["services-id"].value
    team_id          = data.aws_ssm_parameter.apple["team-id"].value
    key_id           = data.aws_ssm_parameter.apple["key-id"].value
    private_key      = data.aws_ssm_parameter.apple["private-key"].value
    authorize_scopes = "email name"
  }
  attribute_mapping = { email = "email", email_verified = "email_verified", name = "name", username = "sub" }
  lifecycle {
    # Cognito fills in Apple's fixed endpoints; they are not credential changes.
    ignore_changes = [
      provider_details["attributes_url"], provider_details["attributes_url_add_attributes"],
      provider_details["authorize_url"], provider_details["oidc_issuer"],
      provider_details["token_request_method"], provider_details["token_url"],
    ]
  }
}

resource "aws_cognito_user_pool_client" "clients" {
  for_each                             = local.callbacks
  name                                 = "${local.product}-${var.environment}-${each.key}"
  user_pool_id                         = aws_cognito_user_pool.users.id
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  callback_urls                        = each.key == "browser" ? [each.value, "${local.origin}/docs/login/callback"] : [each.value]
  logout_urls                          = each.key == "browser" ? ["${local.origin}/"] : [each.value]
  supported_identity_providers         = local.development && each.key != "ios" ? [for idp in local.identity_providers : idp if idp != "SignInWithApple"] : local.identity_providers
  explicit_auth_flows                  = local.development ? ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"] : ["ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true
  access_token_validity                = 15
  id_token_validity                    = 15
  refresh_token_validity               = var.refresh_token_days
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
  read_attributes  = ["email", "email_verified", "identities", "name", "picture"]
  write_attributes = ["email", "name", "picture"]
  depends_on       = [aws_cognito_identity_provider.google, aws_cognito_identity_provider.apple]
  lifecycle { prevent_destroy = true }
}

locals {
  login_origin = var.publish_login_domain ? "https://${local.login_domain}" : "https://${local.domain}.auth.${var.region}.amazoncognito.com"
  metadata = merge({
    user-pool-id      = aws_cognito_user_pool.users.id
    issuer            = "https://${aws_cognito_user_pool.users.endpoint}"
    hosted-origin     = local.login_origin
    authorization-url = "${local.login_origin}/oauth2/authorize"
    token-url         = "${local.login_origin}/oauth2/token"
    userinfo-url      = "${local.login_origin}/oauth2/userInfo"
    revocation-url    = "${local.login_origin}/oauth2/revoke"
    google-enabled    = tostring(var.google_enabled)
    apple-enabled     = tostring(var.apple_enabled)
  }, { for name, client in aws_cognito_user_pool_client.clients : "clients/${name}" => client.id })
}

resource "aws_ssm_parameter" "contract" {
  depends_on = [aws_cognito_user_pool_domain.custom]
  for_each   = local.metadata
  name       = "${local.ssm}/cognito/${each.key}"
  type       = "String"
  value      = each.value
  lifecycle { prevent_destroy = true }
}

output "user_pool_id" { value = aws_cognito_user_pool.users.id }
output "google_redirect_uri" { value = "${local.login_origin}/oauth2/idpresponse" }
output "apple_return_url" { value = "${local.login_origin}/oauth2/idpresponse" }
output "clients" { value = { for name, client in aws_cognito_user_pool_client.clients : name => client.id } }

data "aws_ssm_parameter" "production_waf" {
  count           = local.development ? 0 : 1
  name            = "/platform/waf/cognito-web-acl-arn"
  with_decryption = false
}

resource "aws_wafv2_web_acl_association" "mobile" {
  count        = local.development ? 0 : 1
  resource_arn = aws_cognito_user_pool.users.arn
  web_acl_arn  = data.aws_ssm_parameter.production_waf[0].value
}

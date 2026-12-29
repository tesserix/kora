mock_provider "aws" {
  mock_data "aws_ssm_parameter" { defaults = { type = "SecureString", value = "synthetic-google-credential" } }
  mock_data "aws_caller_identity" { defaults = { account_id = "737498657979" } }
}

run "dedicated_minimum_cost_dev_identity" {
  command = plan
  assert {
    condition     = aws_cognito_user_pool.users.name == "roamie-development-users" && aws_cognito_user_pool.users.user_pool_tier == "LITE"
    error_message = "Kora must own a separate minimum-tier dev user pool."
  }
  assert {
    condition     = aws_cognito_user_pool.users.deletion_protection == "ACTIVE"
    error_message = "Runtime rebuilds must not delete customer identity."
  }
  assert {
    condition     = alltrue([for client in aws_cognito_user_pool_client.clients : !client.generate_secret && toset(client.allowed_oauth_flows) == toset(["code"])])
    error_message = "Public browser/mobile clients must use code grants without a client secret."
  }
  assert {
    condition     = toset(aws_cognito_user_pool_client.clients["browser"].callback_urls) == toset(["https://dev-roamie-api.tesserix.app/docs/oauth2-redirect.html", "https://dev-roamie-api.tesserix.app/docs/login/callback"])
    error_message = "Browser authorization must return only to the exact dev Swagger and protected-login callbacks."
  }
  assert {
    condition     = length(aws_cognito_identity_provider.google) == 1 && alltrue([for c in aws_cognito_user_pool_client.clients : contains(c.supported_identity_providers, "Google")])
    error_message = "All dedicated public clients must use the registered Google provider."
  }
}

run "refuse_another_account" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "838547582458" }
  }
  expect_failures = [data.aws_caller_identity.current]
}

run "development_names_are_unchanged" {
  variables { apple_enabled = false }
  command = plan
  assert {
    condition = (
      aws_cognito_user_pool_domain.login.domain == "roamie-development-737498657979"
      && aws_cognito_user_pool_client.clients["ios"].name == "roamie-development-ios"
      && aws_ssm_parameter.contract["issuer"].name == "/roamie/development/auth/cognito/issuer"
      && aws_cognito_user_pool_client.clients["ios"].refresh_token_validity == 7
      && length(aws_cognito_identity_provider.apple) == 0
      && toset(aws_cognito_user_pool_client.clients["ios"].supported_identity_providers) == toset(["COGNITO", "Google"])
    )
    error_message = "Parameterizing environments must not rename or change any development identity resource."
  }
}

run "production_federates_google_and_apple_without_swagger" {
  command = plan
  override_data {
    target = data.aws_ssm_parameter.production_waf[0]
    values = { type = "String", value = "arn:aws:wafv2:ap-south-1:838547582458:regional/webacl/prod-cognito/00000000-0000-0000-0000-000000000001" }
  }
  variables {
    environment        = "production"
    account_id         = "838547582458"
    api_origin         = "https://roamie-api.tesserix.app"
    apple_enabled      = true
    refresh_token_days = 30
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "838547582458" }
  }
  assert {
    condition     = aws_cognito_user_pool.users.name == "roamie-production-users" && aws_cognito_user_pool.users.deletion_protection == "ACTIVE"
    error_message = "Production needs its own protected pool."
  }
  assert {
    condition     = toset(keys(aws_cognito_user_pool_client.clients)) == toset(["ios", "android"])
    error_message = "Production has no Swagger browser client."
  }
  assert {
    condition = alltrue([for c in aws_cognito_user_pool_client.clients :
      toset(c.supported_identity_providers) == toset(["Google", "SignInWithApple"])
      && contains(c.read_attributes, "identities") && c.refresh_token_validity == 30
    ])
    error_message = "Production clients must offer Google and Apple and read identities for legacy linking."
  }
  assert {
    condition     = aws_cognito_identity_provider.apple[0].provider_type == "SignInWithApple" && aws_cognito_identity_provider.apple[0].attribute_mapping["username"] == "sub"
    error_message = "Apple federation must key users by Apple's stable subject."
  }
  assert {
    condition     = aws_ssm_parameter.contract["issuer"].name == "/roamie/production/auth/cognito/issuer"
    error_message = "Production publishes its contract under its own SSM path."
  }
}

run "production_requires_apple" {
  command = plan
  override_data {
    target = data.aws_ssm_parameter.production_waf[0]
    values = { type = "String", value = "arn:aws:wafv2:ap-south-1:838547582458:regional/webacl/prod-cognito/00000000-0000-0000-0000-000000000001" }
  }
  variables {
    environment   = "production"
    api_origin    = "https://roamie-api.tesserix.app"
    account_id    = "838547582458"
    apple_enabled = false
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "838547582458" }
  }
  expect_failures = [data.aws_caller_identity.current]
}

run "production_mobile_contract_and_waf" {
  command = plan
  override_data {
    target = data.aws_ssm_parameter.production_waf[0]
    values = { type = "String", value = "arn:aws:wafv2:ap-south-1:838547582458:regional/webacl/prod-cognito/00000000-0000-0000-0000-000000000001" }
  }
  variables {
    environment   = "production"
    account_id    = "838547582458"
    api_origin    = "https://roamie-api.tesserix.app"
    apple_enabled = true
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "838547582458" }
  }
  assert {
    condition     = length(aws_wafv2_web_acl_association.mobile) == 1 && alltrue([for c in aws_cognito_user_pool_client.clients : !c.generate_secret && toset(c.allowed_oauth_flows) == toset(["code"]) && toset(c.callback_urls) == toset(["kora:/auth/callback"])])
    error_message = "Production requires the regional WAF and code-only native clients."
  }
}
run "production_google_preview" {
  command = plan
  override_data {
    target = data.aws_ssm_parameter.production_waf[0]
    values = { type = "String", value = "arn:aws:wafv2:ap-south-1:838547582458:regional/webacl/prod-cognito/00000000-0000-0000-0000-000000000001" }
  }
  variables {
    environment    = "production"
    api_origin     = "https://roamie-api.tesserix.app"
    account_id     = "838547582458"
    apple_enabled  = false
    google_preview = true
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "838547582458" }
  }
  assert {
    condition     = alltrue([for c in aws_cognito_user_pool_client.clients : toset(c.supported_identity_providers) == toset(["Google"]) && !contains(c.explicit_auth_flows, "ALLOW_USER_SRP_AUTH")]) && aws_cognito_user_pool.users.admin_create_user_config[0].allow_admin_create_user_only
    error_message = "Preview must allow only Google federation and disable local sign-up."
  }
  assert {
    condition     = lookup(aws_cognito_identity_provider.google[0].attribute_mapping, "picture", "") == "picture" && alltrue([for c in aws_cognito_user_pool_client.clients : contains(c.read_attributes, "picture") && contains(c.write_attributes, "picture")])
    error_message = "Google profile pictures must pass through Cognito to mobile clients."
  }
}

run "development_ios_apple_login" {
  command = plan
  assert {
    condition     = length(aws_cognito_identity_provider.apple) == 1 && contains(aws_cognito_user_pool_client.clients["ios"].supported_identity_providers, "SignInWithApple") && aws_ssm_parameter.contract["apple-enabled"].value == "true"
    error_message = "Kora development must publish Apple login and enable it for iOS."
  }
}
run "production_login_domain" {
  command = plan
  override_data {
    target = data.aws_ssm_parameter.production_waf[0]
    values = { type = "String", value = "arn:aws:wafv2:ap-south-1:838547582458:regional/webacl/prod-cognito/00000000-0000-0000-0000-000000000001" }
  }
  variables {
    login_certificate_arn = "arn:aws:acm:us-east-1:838547582458:certificate/00000000-0000-0000-0000-000000000001"
    environment           = "production"
    account_id            = "838547582458"
    api_origin            = "https://roamie-api.tesserix.app"
    apple_enabled         = true
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "838547582458" }
  }
  assert {
    condition = (
      aws_cognito_user_pool_domain.custom[0].domain == "login-roamie.tesserix.app"
      && aws_cognito_user_pool_domain.login.domain == "roamie-production-838547582458"
      && aws_ssm_parameter.contract["hosted-origin"].value == "https://roamie-production-838547582458.auth.ap-south-1.amazoncognito.com"
    )
    error_message = "Provisioning DNS must leave the current endpoints available."
  }
}

run "publish_production_login_domain" {
  command = plan
  override_data {
    target = data.aws_ssm_parameter.production_waf[0]
    values = { type = "String", value = "arn:aws:wafv2:ap-south-1:838547582458:regional/webacl/prod-cognito/00000000-0000-0000-0000-000000000001" }
  }
  variables {
    publish_login_domain  = true
    login_certificate_arn = "arn:aws:acm:us-east-1:838547582458:certificate/00000000-0000-0000-0000-000000000001"
    environment           = "production"
    account_id            = "838547582458"
    api_origin            = "https://roamie-api.tesserix.app"
    apple_enabled         = true
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "838547582458" }
  }
  assert {
    condition = (
      output.google_redirect_uri == "https://login-roamie.tesserix.app/oauth2/idpresponse"
      && output.apple_return_url == output.google_redirect_uri
      && aws_ssm_parameter.contract["hosted-origin"].value == "https://login-roamie.tesserix.app"
    )
    error_message = "Both providers and the API must use the branded login domain."
  }
}

run "reject_custom_domain_in_development" {
  command = plan
  variables {
    login_certificate_arn = "arn:aws:acm:us-east-1:838547582458:certificate/00000000-0000-0000-0000-000000000001"
  }
  expect_failures = [var.login_certificate_arn]
}

run "reject_publication_without_certificate" {
  command = plan
  variables { publish_login_domain = true }
  expect_failures = [var.publish_login_domain]
}

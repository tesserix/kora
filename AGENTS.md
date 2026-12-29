# Kora builds

Use GitHub Actions for all Kora builds, exports, image publishing, and store submissions. Use the workflows in .github/workflows, including aws-production.yml for production API images and testflight.yml for iOS submissions. Do not run manual builds on a workstation or submit builds directly through EAS. If GitHub Actions is blocked, diagnose it and report the blocker. Keep release approvals and checks in place.

# Build a container image from GitHub Actions

The stack creates a Depot build project, trusts one GitHub repository through
OIDC, and writes the project ID to that repository's `DEPOT_PROJECT_ID` Actions
variable.

1. Configure the Alchemy profile with Depot access and GitHub permission to
   manage Actions variables in the repository.
2. Set `GITHUB_REPOSITORY_OWNER` and `DEPOT_BUILD_REPOSITORY_NAME` to the
   repository's owner and name. Run `pnpm run deploy --profile <profile>`.
3. Add `.github/workflows/build.yml` to the repository with your Dockerfile at
   its root. Run **Build with Depot** from the Actions tab.

The workflow requests a GitHub OIDC token for the build job. GitHub stores only
the project ID. The example runs the build without pushing the image to a registry.

If `DEPOT_PROJECT_ID` already exists, deployment requires `--adopt` to take
ownership of it. Run `pnpm run destroy --profile <profile>` to remove the project,
trust policy, and the Actions variable managed by this stack.

The integration test requires `DEPOT_TEST_TOKEN`,
`DEPOT_TEST_ORG_ID`, `DEPOT_TEST_GITHUB_TOKEN`, `DEPOT_TEST_GITHUB_OWNER`, and
`DEPOT_TEST_GITHUB_REPOSITORY` for a dedicated test organization and repository.

[Depot's GitHub Actions build documentation](https://depot.dev/docs/container-builds/integrations/github-actions)

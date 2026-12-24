# Put it on Google Cloud

Terraform creates everything: one Cloud Run service that never sleeps, the Google sign-in in front of it, a private bucket for the schedule, and an account that can only read your products. A service that never sleeps costs money every hour. It is what lets the portal send messages when nobody has it open.

You need [Terraform](https://developer.hashicorp.com/terraform/install) 1.9 or later, `gcloud`, `gh`, a Google Cloud project with billing, and permission to manage it and to give roles in the projects of your products. The sign-in works for the accounts of the organization of the project.

## 1. Your copy

The deploy only publishes a commit of `main` that passed its checks in GitHub Actions. So first put your copy on GitHub, with Actions turned on.

Write `portal.config.json` as [Configuration](configuration.md) says, and try it on your computer. It is not in Git, so keep a copy somewhere safe.

## 2. GitHub

Create a [GitHub App](https://docs.github.com/en/apps/creating-github-apps) in your organization, without a webhook, and with these repository permissions, all read-only: Actions, Checks, Commit statuses, Contents, Metadata, Pull requests and Variables. Install it on the repositories of your products, and create a private key.

Store both values in Secret Manager. Terraform only needs their names, so the values never go through it.

```bash
printf %s "123456" | gcloud secrets create on-call-portal-github-app-id --data-file=- --project=acme-tools
```

```bash
gcloud secrets create on-call-portal-github-app-key --data-file=the-key.pem --project=acme-tools
```

If you cannot create an App, a fine-grained token with the same permissions also works, with `github_token_secret`. Remember that it expires.

## 3. Slack

This is optional. Without it, the portal does not show alerts or send messages.

Create an app in [api.slack.com/apps](https://api.slack.com/apps) from the manifest `slack-app.json`, and give it the icon in `assets`. Install it, invite it to your channels with `/invite`, copy its bot token, and store it:

```bash
pbpaste | tr -d '\n' | gcloud secrets create on-call-portal-slack-token --data-file=- --project=acme-tools
```

`pbpaste` is for a Mac. On Linux, use `xclip -o` or `wl-paste`.

## 4. The copilot

This is optional. Without it, the portal has no copilot.

Create an API key in the [Claude Console](https://platform.claude.com/settings/keys), in a workspace of its own so that you can limit what it spends, and store it:

```bash
pbpaste | tr -d '\n' | gcloud secrets create on-call-portal-anthropic-key --data-file=- --project=acme-tools
```

What it sends to Anthropic is in [SECURITY.md](../SECURITY.md).

## 5. Calls after hours

This is optional. Without it, the portal calls nobody.

In [Twilio](https://console.twilio.com), get a number with voice. In the voice settings, allow calls to the countries where your team is. Then create a restricted API key that can only create calls, and store the three values:

```bash
printf %s "AC..." | gcloud secrets create on-call-portal-twilio-account --data-file=- --project=acme-tools
```

```bash
printf %s "SK..." | gcloud secrets create on-call-portal-twilio-key --data-file=- --project=acme-tools
```

```bash
pbpaste | tr -d '\n' | gcloud secrets create on-call-portal-twilio-secret --data-file=- --project=acme-tools
```

Write what calls in `onCall.calls` of your [configuration](configuration.md#on-call), and publish with `twilio_secrets` and `twilio_from`. Each person adds their phone in Schedule and chooses “Call me to try it”. When it has worked for everybody, set `phone_calls = true` and publish again.

## 6. Sentry and Datadog

This is optional. Without it, the portal only knows what Sentry and Datadog write in Slack. You can connect only one of them.

In Sentry, create an internal integration in **Settings → Developer Settings**, with **Issue & Event: Read** and nothing else. Copy its token, and store it:

```bash
pbpaste | tr -d '\n' | gcloud secrets create on-call-portal-sentry-token --data-file=- --project=acme-tools
```

In Datadog, create a service account in **Organization Settings → Service Accounts**, and an access token for it with only the scopes `monitors_read` and `events_read`. Store it too:

```bash
pbpaste | tr -d '\n' | gcloud secrets create on-call-portal-datadog-token --data-file=- --project=acme-tools
```

Write what belongs to each product in your [configuration](configuration.md#sentry-and-datadog), and publish with `sentry_token_secret` and `datadog_token_secret`. What the portal reads is in [SECURITY.md](../SECURITY.md).

## 7. Your values

```bash
cp terraform/example.tfvars terraform/portal.tfvars
```

Write your project, who can open the portal and the names of the secrets. The other options are in `terraform/variables.tf`. Git ignores this file.

Terraform writes down what it created in its state, and your configuration is part of it. By default the state is a file in the `terraform` folder. For a team, keep it in a private bucket with a file such as `terraform/backend.local.tf`, which Git also ignores:

```hcl
terraform {
  backend "gcs" {
    bucket = "acme-terraform-state"
    prefix = "on-call-portal"
  }
}
```

## 8. Publish it

```bash
gcloud auth application-default login
```

```bash
./deploy.sh plan
```

```bash
./deploy.sh
```

`plan` changes nothing. The second one checks that the commit passed, builds its image, and shows each change before it asks you to accept it. The first time it asks twice, because the image needs a place first.

At the end it says the address. Open it as the `firstLead` of your configuration, go to Schedule, add the team, and confirm the order. From then on, the direct messages are on.

If you already have a schedule on your computer, copy it before you open the portal:

```bash
gcloud storage cp data/on-call.json gs://acme-tools-on-call-portal/on-call.json --if-generation-match=0
```

## An address of yours

[Verify the domain](https://cloud.google.com/run/docs/mapping-custom-domains) with the account that runs Terraform, set `domain`, and publish again. `terraform -chdir=terraform output dns_records` says what to add to your DNS. Not every region has this, and that page says which ones do.

## Later

| To | Do this |
| --- | --- |
| Publish a new version | Merge it to `main`, wait for its checks, and run `./deploy.sh` |
| Change the configuration, or who can open it | Change your file and run `./deploy.sh`. A new configuration starts a new version of the service |
| Change a key | Add a version to its secret, and deploy a new revision of the service so that it reads it |
| Stop the messages | Set `slack_direct_messages = false` and run `./deploy.sh` |
| Stop the calls | Set `phone_calls = false` and run `./deploy.sh` |
| Go back | Revert the change in `main` and publish it, or send the traffic to an earlier revision in Cloud Run |
| Remove it | Take `prevent_destroy` out of the bucket and run `terraform destroy`. The schedule goes too |

To keep your values in another place, set `PORTAL_TFVARS` to the full path of the file.

## If you already have some of this

Terraform can take what exists instead of creating it again. Write [import blocks](https://developer.hashicorp.com/terraform/language/import) in a file such as `terraform/imports.local.tf`, and check with `./deploy.sh plan` that it does not replace anything.

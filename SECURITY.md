# Security

Report a vulnerability through GitHub private vulnerability reporting on this repository: Security → Advisories → Report a vulnerability.

Do not open a public issue for a security problem, and do not include tokens, names of people or customer data in the report.

## Design

- Hosted, Google signs people in before anything reaches the portal (Identity-Aware Proxy), and only the accounts on your list get in. The portal checks the signature of Google again on every request.
- On a computer there is no sign-in, so it only listens on `127.0.0.1` and refuses any other host name.
- It reads GitHub and Google Cloud with read-only access. With a GitHub App, it asks for a token that can only read, even if the App can do more.
- It writes in two places, the on-call schedule, in a private bucket or a file, and messages in Slack. With Twilio, it also starts phone calls.
- The phones of the team are next to the schedule, in the same private place. Only each person and the leads can change one. The pages only get its last two digits, and the history, the logs and the copilot never have it. Twilio gets the number that it calls, and the words of the call, which come from the configuration and never from an alert.
- Keys live in Secret Manager. They are never in the image, in Terraform or in the configuration.
- The text of the alerts in Slack is not trusted. Addresses, emails, quoted text and long ids are removed before a title is shown, and the text of the watched channels is never kept.
- The copilot sends Claude, the model of Anthropic, the question and what the pages show: names of people, titles of alerts and pull requests, the guide, and addresses. It sends no emails and no keys. It has no tools, so it cannot change anything, and the text of an alert that tries to give it orders can only change its words. Its links only open pages of the portal and addresses that are in its data. The portal does not keep the questions or the answers.
- The configuration has names of people, channels and projects. Keep it out of a public repository.

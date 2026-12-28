# Configuration

Everything that changes from one company to another is in one JSON file. The portal checks it when it starts, and says everything that is wrong with it at once.

It looks for the file in this order:

1. The address in `PORTAL_CONFIG`.
2. `portal.config.json`, in the folder of the portal. Git ignores it.
3. On a computer, `config/example.json`. The hosted portal does not start without a configuration of its own.

Start from `config/minimal.json`, which has one product and little else. `config/example.json` has everything. The exact rules are in `src/lib/settings.ts`.

## The company

| Field | What it is |
| --- | --- |
| `company` | Its name |
| `timeZone` | The time zone of every hour in the portal, such as `America/New_York` |
| `timeZoneLabel` | How to call it in a sentence. Without it, the city of the time zone |
| `slackUrl` | The address of your Slack, such as `https://acme.slack.com` |
| `bots` | GitHub accounts that are bots but look like people, to leave them out of the times |

## Products

Each one of `products` has:

| Field | What it is |
| --- | --- |
| `id`, `name` | A short id for the addresses, and the name that people read |
| `repo` | `owner/repository` in GitHub |
| `mergeBranch` | Where pull requests are merged |
| `productionBranch` | Where production is. `main` by default |
| `release` | How it gets to production. See [Releases](#releases) |
| `endpoints` | Addresses that answer when the product is well. The portal asks each one, without any key |
| `googleCloud` | `project`, `region` and `productionSuffix`. The portal reads the Cloud Run services and jobs, and the Cloud Scheduler tasks, whose name ends in the suffix. Leave the suffix out if the whole project is production |
| `databases` | `project` and `instances` in Cloud SQL |
| `mergeQueue` | Only if [howdycom/merge-queue](https://github.com/howdycom/merge-queue) merges its pull requests. See below |
| `sentryProjects` | The short names of its projects in [Sentry](#sentry-and-datadog). A project can only be in one product |
| `datadogMonitors` | A search of [Datadog](#sentry-and-datadog) that finds its production monitors, such as `team:shop env:production` |
| `missing` | What the portal cannot check about this product, in one sentence. It is shown wherever that would be, and the product says “Partly checked” |
| `watchedElsewhere` | What watches the services and tasks that the portal does not read, in one sentence, such as Datadog with its monitors in `datadogMonitors`. Only Health says it, and the product does not say “Partly checked” |
| `windows` | When a release opens, as `opensUtcHour` and `weekdays` (0 is Sunday). They only say what is next: the schedule is the one of your workflows, so change both together |
| `skipDays` | Days without releases, as `month-day` |

## The merge queue

`mergeQueue` is for the products whose pull requests go in one at a time with [howdycom/merge-queue](https://github.com/howdycom/merge-queue). The portal shows which one has the turn, the ones that come next with the reason for each place, and the ones that the queue passes over. If something could go in and nothing did for 3 hours, without a release that pauses the merges, it says that the queue is not moving.

The portal works out the order with the same rules as the action, so give both the same values. What you leave out has the default of the action.

| Field | What it is |
| --- | --- |
| `readyLabel` | The label that puts a pull request in the queue. `ready to merge` by default |
| `processingLabel` | The label that the queue gives to the one that has the turn. `merge-queue: processing` by default |
| `tier1Labels` | The labels that go first, the most urgent one at the beginning. Only `bug` by default |
| `tier1TitleRegex` | The titles that go as early as the first of those labels. Those that start with `[HOTFIX]` by default |
| `tier2TitleRegex` | The titles that go next. Those that start with `[HCP-` by default. For issues of GitHub, use `^\\[#\\d+` |
| `deprioritizedTitleRegex` | The titles that go after the ones without a ticket. Those that start with `[TECH]` by default |
| `deprioritizedAuthors` | Whose pull requests go last. Only `dependabot` by default |
| `blockLabels` | The labels that hold a pull request. `dont merge` and `do not merge` by default |
| `evictOnRequiredFail` | `true` if the queue passes over a pull request when a check that it needs failed. `false` by default, and then that one gets its turn too |
| `repairs` | Only if a bot repairs the pull requests that the queue cannot take, such as one that resolves their conflicts. See below |

### Repaired pull requests

With `repairs`, Pull requests has a Repairs tab. It says how many the bot repaired in the last 14 days and how many it could not, how many of those were merged and how long it took, and which ones wait for a person, with what each one needs. One that is already in the queue does not wait. The bot has to put a label on each one that it repairs, and write a comment on each one when it will not try it again. With `"repairs": {}`, its account, the labels and the words of the comment are the ones by default.

One that was merged says “Held for review” if the bot held it, and “Held, then approved” only when a person approved it on GitHub between the repair and the merge.

| Field | What it is |
| --- | --- |
| `account` | The account that the bot uses. What anybody else writes or labels does not count as its work. `github-actions` by default, which is the one of the workflows |
| `label` | The label of a repaired pull request. `queue repaired` by default |
| `holdLabel` | The label that the bot leaves when a person has to read the change. `dont merge` by default. It also has to be in `blockLabels` |
| `attemptText` | Words that are in the comment that the bot leaves when it will not try again, also when it could not repair it. `automatic attempt for this pull request` by default, so it does not matter if that was its only attempt or the final one |

## Releases

`release.style` is one of three. All of them have `deployWorkflow`, the file of the GitHub Actions workflow that deploys to production.

### `pull-request`

A pull request from `mergeBranch` to `productionBranch` is the release, and merging it deploys. The portal says if it waits for its checks, for an approval, or has a conflict.

| Field | What it is |
| --- | --- |
| `openingWorkflow` | The workflow that opens the pull request, if there is one, to tell when it fails |
| `backportBranch` | The beginning of the branch that brings a hotfix back to `mergeBranch`, if that stops the next release |

### `direct`

Each merge to `mergeBranch` goes to production on its own. The portal follows the runs of `deployWorkflow` on that branch.

| Field | What it is |
| --- | --- |
| `lockStatus` | The commit status that pauses the merges while it is pending. `deploy-lock` by default |

### `announced`

A scheduled workflow announces the release in Slack, waits for objections, and then deploys. This one needs your workflows to follow an agreement, because GitHub does not know what an announcement is. If you do not have it yet, start with one of the other two.

| Field | What it is |
| --- | --- |
| `gateWorkflow` | The workflow that announces and decides |
| `decisionHours` | The hours between the announcement and the decision. 2 by default |
| `freezeVariable` | The repository variable that stops every release while it is `true`. `DEPLOY_FREEZE` by default |
| `freezeGuide` | The page that explains a freeze |
| `announceJob` | The name of the job that announces |
| `noReleaseStep`, `manualStep` | The steps of that job that only run on a day without releases, and when something has to be applied by hand first |

The agreement, which the runs of `gateWorkflow` keep in their artifacts:

| Artifact | When | What is in it |
| --- | --- | --- |
| `production-release-state` | The release was announced | One JSON file: `sha`, and `channel` with `thread_ts` or `go_ts` for the link to the Slack thread |
| `production-release-approved-<anything>` | It was approved | One JSON file with the `sha` that goes out |
| `production-release-held-<id of the run that announced it>-<HHMM>` | Somebody said No Go | The end of the name is the UTC time at which the window closes |

After an approval, `deployWorkflow` runs with the title `Production release <id of the run that approved it>`. When it ends well, it publishes a GitHub Release whose target is the commit. If it pauses the merges, it saves a `deploy-lock` artifact, with one JSON file: `locked`, `release`, `since`, `until` and `run_url`.

## Plain names

`parts` says what each service, task and database is called, by its name in Google Cloud without the suffix. Who is on call may not know what `studio-export-license` is, but they understand “The export license check”.

```json
"studio-export-license": {
  "label": "The export license check",
  "does": "Checks that the video encoder still has a valid license, so Studio can export."
}
```

## Slack

| Field | What it is |
| --- | --- |
| `alertChannels` | Where bots write alerts: the `id` of the channel, its `name` and its `product`. The portal shows them, and its copilot can read their threads |
| `watchedChannels` | Where people write, such as support. Who is on call hears about each new message, and its text is never kept or shown |
| `announceChannel` | The name of the channel of the Monday announcement, for the example in Schedule |

The id of a channel is at the end of its details in Slack, and starts with C or G.

## On call

| Field | What it is |
| --- | --- |
| `handoverHour` | The hour at which turns change, on Mondays. 9 by default |
| `firstLead` | `name` and `email` of who can add the rest of the team. It is only used while there is no team |
| `calls` | What also [calls by phone](../README.md#calls-after-hours) after hours. Without it, the portal has no calls and asks for no phones |

The team, its turns and its phones are not here. They are changed in the portal, in Schedule.

```json
"calls": {
  "from": 18,
  "to": 9,
  "alerts": [
    { "alert": "uptime-Acme Shop", "says": "The shop is down" },
    { "alert": "datadog-8801", "says": "Payments are too slow" }
  ]
}
```

| Field | What it is |
| --- | --- |
| `from`, `to` | When the day ends and when it starts, in the time zone of who is on call. 18 and 9 by default. The whole weekend counts too |
| `alert` | Which one: `datadog-` and the number of the monitor, for everything that it watches, `uptime-` and the name of the monitor in UptimeRobot, or `sentry-` and the number of the issue. It has to arrive in one of the `alertChannels` |
| `says` | What the call says, in English. The text of the alert is never read aloud |

When a monitor of Datadog watches several apps, the portal tells them apart by the title of each alert. Do not put in the name of the monitor something that changes, such as `{{value}}`, because then a recovery does not close its alert. The title also has to say which app it is, as Datadog does by itself with “on app:web” at the end. Without that, a 👀 counts for the whole monitor.

## The guide

`guide` is what the portal says to do. It is the part that is worth writing with your team.

| Field | What it is |
| --- | --- |
| `meaning`, `alertSteps` | What being on call means, and what to do with each alert |
| `channels` | What arrives in each channel and what it needs. Use `gap` and `page` for a product whose alerts do not reach Slack |
| `otherPlaces` | Other places where a problem can show up |
| `cases` | What to do in each case: `title`, `from` (one of the channels or places), `steps` and `links`. `leads` is `onCall` unless you say `releases` or `backup`, and `urgent` marks it |
| `help` | Who to ask for each thing |
| `releaseMeaning`, `releaseSteps`, `releaseLinks` | The same for who runs the releases |
| `runbooks` | Links to your runbooks, by product |

Four cases are needed, because the portal opens them for the problems that it finds: `site-down`, `new-error`, `release-failed` and `background`. If a product has a merge queue, `merge-queue` is needed too. If another case explains a problem better, give it the beginning of the id of that problem in `findings`, as in `task-studio-studio-export`: the kind of problem, the product and the name.

## Sentry and Datadog

Both are optional, and each one works without the other. With them, the portal reads the open errors and the monitors that are not well every minute, joins each one with its alert in Slack, and shows the ones that never arrived there. It does not send messages or calls about them.

```json
"sentry": { "organization": "acme" },
"datadog": { "site": "datadoghq.com" }
```

| Field | What it is |
| --- | --- |
| `sentry.organization` | The short name of your organization in Sentry |
| `sentry.environment` | Only the errors of this environment count. `production` by default, and `null` for all of them |
| `sentry.url` | The address of your Sentry, if you host it. `https://sentry.io` by default |
| `datadog.site` | The [site](https://docs.datadoghq.com/getting_started/site/) of your account. `datadoghq.com` by default |

Then say in each product which `sentryProjects` and `datadogMonitors` are its own. From Sentry come the errors that nobody resolved or archived, with the level error or fatal, that happened in the last 14 days. From Datadog come the monitors that fail, warn or have no data, without the muted ones.

Each one needs a [token](deploy.md#6-sentry-and-datadog). Until it has one, the portal says that it is not connected yet.

## Environment

Terraform sets these on the server. On a computer, put the ones you need in `.env.local`.

| Variable | What it does |
| --- | --- |
| `PORTAL_CONFIG` | Where the configuration is |
| `PORTAL_URL` | The address of the portal, for the links in the messages |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | The GitHub App that reads your repositories |
| `GITHUB_TOKEN` | A token that can read them, when there is no App. On a computer without any of them, the portal uses the session of `gh` |
| `ON_CALL_BUCKET` | The bucket with the schedule. Without it, the schedule is in `data/on-call.json` |
| `ON_CALL_SLACK_TOKEN` | The token of the Slack app. With it, and once a lead confirms the order, the direct messages are on |
| `ON_CALL_SENTRY_TOKEN` | A token of Sentry with `event:read`. It also needs `sentry` in the configuration |
| `ON_CALL_DATADOG_TOKEN` | A token of Datadog with `monitors_read` and `events_read`. It also needs `datadog` in the configuration |
| `ON_CALL_SLACK_DM` | `off` stops the direct messages |
| `ON_CALL_SLACK_DM_FINDINGS` | `on` also tells the problems that the portal finds by itself |
| `ON_CALL_SLACK_CHANNEL` | The id of a channel. It turns on the Monday announcement there, and the personal reminders |
| `ON_CALL_CALLS` | `on` turns on the calls after hours. They also need the token of Slack, the four values of Twilio, and `onCall.calls` in the configuration |
| `ON_CALL_TWILIO_ACCOUNT` | The SID of the Twilio account, which starts with AC |
| `ON_CALL_TWILIO_KEY`, `ON_CALL_TWILIO_SECRET` | The SID and the secret of an API key of that account |
| `ON_CALL_TWILIO_FROM` | The Twilio number that the calls come from, with + and the country code |
| `ANTHROPIC_API_KEY` | The key of the [copilot](../README.md#copilot). With it, everybody who can open the portal has the copilot |
| `IAP_AUDIENCE` | Which Google sign-in to trust. Only for the server |

If you connect Slack on your computer while the hosted portal is running, set `ON_CALL_SLACK_DM=off`, so that nobody gets each message twice. Leave `ON_CALL_CALLS` out there too.

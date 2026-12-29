# On-call Portal

What whoever is on call needs, in one place: what is broken and what to do, who is on it, what is live, how healthy it is, and how long pull requests take.

It is for teams with a few products and one on-call rotation. It reads GitHub, Google Cloud, Slack, and also Sentry and Datadog if you connect them, and says in plain words what is happening and what to do. The only thing it saves is the on-call schedule, with the phones of the team if you use the calls.

[Howdy](https://howdy.com) built it to look after its own products. Nothing in the code depends on Howdy: your products, channels, guide and runbooks go in one file.

![Product status, weekly assignments, and problems that need attention](assets/screenshots/home.png)

*All the screenshots are from the demo, with a made-up company.*

## Try it

You need the Node version of `.nvmrc`, and no accounts.

```bash
npm ci
npm run demo
```

Then open http://localhost:4311. The demo never leaves your computer: a made-up company answers in the place of GitHub, Google Cloud, Slack, Sentry and Datadog. You can change its schedule too. It is gone when you stop it.

## Use it with your products

1. Copy `config/minimal.json` to `portal.config.json`, which Git ignores, and write your products in it. [Configuration](docs/configuration.md) explains each part, and `config/example.json` is a complete one.
2. Sign in with `gh auth login` and `gcloud auth login`. On a computer, the portal reads with those two sessions.
3. Build it and start it, and open http://localhost:4310.

```bash
npm run build
npm start
```

The first start reads eight weeks of pull requests, which takes about a minute. After that it is quick, because closed days are kept in `.cache`. The schedule is kept in `data/on-call.json`.

When it looks right, [put it on Google Cloud](docs/deploy.md) with Terraform, behind the Google sign-in.

## What it shows

| Page | What it says | Where it comes from |
| --- | --- | --- |
| Home | How each product is, who is on it this week, and what needs attention. The state of a product takes you to its problem | The rules in `src/lib/status.ts`, over everything below. Of the pull requests, only a merge queue that does not move. Of Sentry and Datadog, only the monitors that fail |
| On call | What is failing now, who leads it and what to do. Also the guide for each case, and the schedule | The schedule, the guide of your configuration, the reactions in Slack, and Sentry and Datadog if they are connected |
| Releases | What is live, what goes out next, what stops it, and in which release a pull request went out | GitHub Actions, pull requests and releases |
| Health | Services, scheduled tasks, health checks and databases | Cloud Run, Cloud Scheduler, Cloud SQL, Cloud Monitoring, and your health addresses |
| Pull requests | Which pull request has the turn in the merge queue, what goes in next and why. Also what a bot repaired for the queue and what still waits for a person, what each open one waits for, what to do with the approved ones that are stuck, how long changes take to reach production, where that time goes, whether it gets slower or faster, and on which days and at what hours a change waits much longer | GitHub, and [howdycom/merge-queue](https://github.com/howdycom/merge-queue) for the queue. Bots are left out of the times |

A product does not have to use all of it. What the portal cannot check, it says.

## On call

- Each week one person is on call and another one runs the releases. The backup is the next person on the on-call list who is free. Turns change on Mondays.
- Anyone in the team can hand over or swap a turn. Only leads change the rotation and the team. Every change is in the history. The portal knows who you are by your Google account.
- A failed or stopped release goes to whoever runs the releases, and everything else to who is on call.
- Whether somebody is on it comes from Slack: 👀 on the alert from who is on call means “on it”, 👀 from anybody else means that person is looking, and ✅ means closed. A reply without 👀 does not count.
- The portal understands the alerts of Sentry, Datadog and UptimeRobot, and the ones from any bot with “deploy” in its name. When one monitor of Datadog watches several apps, each app is an alert of its own, with its own 👀. If you connect Datadog, an app that fails without an alert stays apart, also when somebody has another one.
- With [Sentry and Datadog](docs/configuration.md#sentry-and-datadog) connected, the page also has what never arrived in Slack. Each problem is one row, with its alert in Slack if there is one, and what nobody has goes first. An error that happens a lot stays there while it goes on, with 100 times in 7 days and 10 in the last 24 hours, because Slack is not told about it each time. This part is a beta: it only shows in the portal, and sends no message and no call. The rules are in `src/lib/on-call/signals.ts`.
- Who is on call gets a direct message for each new message in the channels, within a minute. Several that arrive together go in one. Left out: replies in threads, tests, recoveries, what that person wrote or already reacted to, and what has a ✅. The rules are in `src/lib/on-call/notices.ts`.
- If Slack says that it cannot deliver that message to who is on call, it goes to the backup, and Schedule says why. With any other failure it is tried again.
- In the watched channels, where people write, the text is never kept, shown or copied.
- The portal can also send a direct message about the problems that it finds by itself. That is off until you turn it on. The rules are in `src/lib/on-call/found.ts`.
- Nothing is sent until a lead confirms the order of the team.

## Calls after hours

With a [Twilio](https://www.twilio.com) number, the alerts that you choose also call by phone. It is off until you turn it on.

![The calls after hours, with what calls and the phones of the team](assets/screenshots/calls-after-hours.png)

- After hours is from 18:00 to 09:00 and the whole weekend, in the time zone of who is on call. You can change the hours.
- Who is on call gets a call at once and another one 5 minutes later. After 10 minutes, it calls the backup. If somebody has no phone, or Twilio cannot call them, the call goes to the other person at once.
- A 👀 or a ✅ in Slack from anybody stops the calls, and so does the recovery of the alert.
- Each person adds their phone in Schedule and can ask for a call to try it. Leads can do it for the rest.
- The portal warns when it cannot reach who is on call or the backup.
- A silent phone does not ring. Save the number of the calls as a contact that can ring during Do Not Disturb.

The rules are in `src/lib/on-call/calls.ts`, and [Put it on Google Cloud](docs/deploy.md#5-calls-after-hours) says how to connect it.

## Copilot

With a key of the [Claude API](https://platform.claude.com), every page has a copilot. Ask it what is happening in your own words and in any language, or choose “Explain this” next to a problem or an alert.

![The copilot explains a failing task, next to the list of problems](assets/screenshots/copilot.png)

- It answers only from what the portal shows, and links each answer to its source. What the portal does not know, it says, with where to look.
- “Explain this” next to an alert also reads its thread in Slack, so the answer has the cause that the team found, what they decided, and who said it. If nobody wrote there, it says so.
- With [Sentry and Datadog](docs/configuration.md#sentry-and-datadog) connected, that answer also says if the problem is new or came back, how often it happened in the last 14 days and how many people it reached, to help to decide what goes first.
- It only reads. It cannot approve, release, react or write to anybody.
- It does not compare people.
- Each person can ask 40 questions in an hour. The key is on the server, and [SECURITY.md](SECURITY.md) says what goes to Anthropic.

Without a key there is no copilot, and the rest of the portal is the same. The demo does not have it, because it never leaves your computer.

## How we use it at Howdy

- **One team, three products.** The same people take turns for all of them, so who is on call may be looking at a product that somebody else built. That is why the portal uses plain names, and says what each part does for people before its technical name.
- **Three ways to release.** One product opens a release pull request that somebody approves. Another one announces the release in Slack and goes out two hours later, unless somebody reacts with ❌. The third one goes out with each merge. They are the three release styles of the [configuration](docs/configuration.md#releases), and the portal shows all of them in the same way.
- **Two roles each week.** Who is on call looks at problems, and somebody else runs the releases.
- **Reactions, not another tool.** Alerts already arrive in Slack. A 👀 at the beginning and a ✅ at the end are enough for everybody to know who is on it.
- **The guide says what to do first.** Unblock people, then look for the cause. Say what happened and what to do meanwhile, without technical words. Write again when the fix is in production, not when it is merged.
- **Few messages.** The problems that the portal finds by itself are on its pages. We have not turned on the messages about them.

`config/example.json` follows our way of working, with a made-up company. Take what helps you and change the rest.

## What it does not do

- It only calls about alerts that arrive in Slack. If the portal, Slack or Twilio is down, nobody is called, so let something else watch the portal itself.
- A call cannot be answered with a key. To take an alert, react to it in Slack.
- It only checks services, tasks and databases on Google Cloud. For a product that runs elsewhere, it still has the releases, the pull requests, the health addresses and the alerts in Slack. Say what is missing in `missing`, and the portal shows it. If Sentry or Datadog already watch it, say so in `watchedElsewhere` instead.
- It does not know if a health address checks its database. It only says whether it answers.
- It only reads repositories on GitHub. With a GitHub App, all of them have to be in one organization.

## Rules to keep

- Something that could not be read says “No data”. It never looks healthy.
- Times are per product, never per person.
- Every answer carries the headers of `src/lib/security-headers.ts`: no other page can show the portal inside it, and the browser only loads and runs what comes from the portal.
- On a computer the server listens on `127.0.0.1` and refuses any other host name, because there is no sign-in. Hosted, it refuses any request that Google did not sign.

## More screenshots

### Copilot

![The button of the copilot, and “Explain this” next to each problem](assets/screenshots/copilot-buttons.png)

<img src="assets/screenshots/copilot-phone.png" alt="The copilot on a phone" width="390">

With Sentry connected, “Explain this” starts with the numbers of the error. The answer in this one is an example, written by hand.

![An error of Sentry with its times per day, and under them whether to look at it now and what to do first](assets/screenshots/copilot-error.png)

### Calls after hours

![Each person saves their phone, and can ask for a call to try it](assets/screenshots/calls-phone.png)

<img src="assets/screenshots/calls-small-screen.png" alt="The calls after hours on a phone" width="390">

### On call now

![Current on-call assignments, failing tasks, and the other alerts of Sentry, Datadog and Slack](assets/screenshots/on-call-now.png)

<img src="assets/screenshots/on-call-phone.png" alt="The other alerts on a phone" width="390">

### On-call guide

![Response steps for a new Sentry or Datadog error](assets/screenshots/on-call-guide.png)

### On-call schedule

![Weekly rotation for on call, releases, and backup](assets/screenshots/on-call-schedule.png)

### Releases

![Next releases, pull request lookup, and release history](assets/screenshots/releases.png)

### Health

![Services, scheduled tasks, health checks, and databases](assets/screenshots/health.png)

### Pull requests

![The merge queue of each product](assets/screenshots/pull-requests.png)

![What a bot repaired for the merge queue, and what still waits for a person](assets/screenshots/pull-requests-repairs.png)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) to report a vulnerability.

Licensed under the [MIT License](LICENSE).

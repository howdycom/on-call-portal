export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { warmUp } = await import('./lib/data.ts')
  void warmUp()
  const { sendDueMessages, slackSettings } = await import('./lib/on-call/slack.ts')
  const { directMessageToken, notifyRound } = await import('./lib/on-call/notify.ts')
  const token = directMessageToken()
  if (token) {
    setInterval(() => void notifyRound(token), 60_000)
    void notifyRound(token)
  }
  const { callAccess, callRound } = await import('./lib/on-call/calls.ts')
  const access = callAccess()
  if (access) {
    setInterval(() => void callRound(access), 60_000)
    void callRound(access)
  }
  const slack = slackSettings()
  if (!slack) return
  const send = () =>
    sendDueMessages(slack, Date.now()).catch((error: unknown) => console.error('Could not send Slack messages', error))
  setInterval(send, 60_000)
  void send()
}

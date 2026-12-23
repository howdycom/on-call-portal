/** What the panel and the server agree on. It has nothing of the server, so the browser can load it. */
export const MAX_QUESTION = 600
export const MAX_ANSWER = 6000
/** How many earlier questions go along with a new one, so that “and who is next?” makes sense. */
export const MAX_EARLIER = 4

export interface Turn {
  question: string
  answer: string
}

export interface Question {
  /** The page where the person is, with its filters. */
  page: string
  question: string
  /** The id of the alert that it is about, when it comes from one. */
  alert?: string
  earlier: Turn[]
}

export const FAILED = 'The copilot could not answer.'

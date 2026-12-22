'use server'

import { revalidatePath } from 'next/cache'
import { refreshScope, SCOPES, type Scope } from '../lib/data.ts'

export async function refreshPage(form: FormData): Promise<void> {
  const scope = form.get('scope')
  if (!SCOPES.includes(scope as Scope)) throw new Error('Unknown page')
  await refreshScope(scope as Scope)
  revalidatePath('/', 'layout')
}

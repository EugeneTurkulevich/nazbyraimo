import { getApps, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

if (getApps().length === 0) initializeApp()

export const db = getFirestore()
// Необовʼязкові поля зі значенням undefined просто пропускаються.
try {
  db.settings({ ignoreUndefinedProperties: true })
} catch {
  // settings() можна викликати лише один раз до першого використання.
}

export const auth = getAuth()

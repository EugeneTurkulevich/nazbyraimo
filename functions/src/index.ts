import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https'
import { setGlobalOptions } from 'firebase-functions/options'
import { onSchedule } from 'firebase-functions/scheduler'
import { logger } from 'firebase-functions/logger'
import { LIMITS, REGION } from './config'
import { ENFORCE_APP_CHECK, TOKEN_ENC_KEY, defaultDeps } from './runtime'
import type { Actor, Deps } from './core'
import { countUsersForAdmin, listUsersForAdmin, signOutUserForAdmin, userDetailForAdmin } from './admin-users'
import { addJar, listJars, pollDueJars, removeJar, setJarShow } from './bank'
import { addCollectionJar, allocateBankItem, dismissBankItem, removeCollectionJar, setCollectionJarShow, undoBankAllocation } from './collection-bank'
import { adminDeleteFundraiser, deleteFundraiser, housekeeping, previewDeletion, restoreFundraiser } from './deletion'
import { createCollection, setCollectionMembers, updateCollection } from './collections'
import { addContribution, rejectContribution } from './contributions'
import { addExpense, rejectExpense, updateExpense } from './expenses'
import { deletePeopleList, savePeopleList } from './people'
import { createFundraiser, recomputeFundraiser, setFundraiserStatus, setParticipantTerms, updateFundraiser } from './fundraisers'
import { addMembership, assignMember, claimReceipt, removeMembership, revokeMember } from './members'
import { blockFundraiser, blockUser, resolveReport, submitReport } from './moderation'
import { addPayment, rejectPayment, updatePayment } from './payments'
import {
  addPurchase,
  cancelPurchase,
  netSociety,
  setAutoAcceptance,
  settleCancel,
  settleConfirm,
  settleConfirmQr,
  settlePaid,
  settlePreview,
  settleQr,
  settleReceived,
  settleReject,
  updatePurchase,
} from './society-balance'
import {
  acceptInbox,
  addSocietyNames,
  attachFundraiser,
  confirmByReceipt,
  createSlotInvite,
  createSociety,
  createSocietyQr,
  declineInbox,
  detachFundraiser,
  inviteAccounts,
  inviteByEmail,
  joinSociety,
  leaveSociety,
  previewSocietyJoin,
  purgeExpiredInvites,
  removeSocietySlot,
  renameSociety,
  setProfileNick,
  setSocietyNick,
  syncEmailInvites,
} from './societies'
import { setTelegram, testTelegram } from './telegram'
import { cancelVote, castVote, createVote, createVoteFund, markVote } from './votes'

setGlobalOptions({ region: REGION, maxInstances: LIMITS.maxInstances })

type Handler<T> = (deps: Deps, actor: Actor, data: unknown) => Promise<T>

interface CallableOptions {
  /** Вимагати підтверджений email (проти спаму при створенні сутностей). */
  verified?: boolean
  secrets?: (typeof TOKEN_ENC_KEY)[]
}

function actorOf(request: CallableRequest): Actor {
  const auth = request.auth
  if (!auth) throw new HttpsError('unauthenticated', 'Потрібен вхід в акаунт')
  const token = auth.token as { name?: string; email?: string; email_verified?: boolean; admin?: boolean }
  return {
    uid: auth.uid,
    displayName: token.name ?? token.email?.split('@')[0] ?? 'Учасник',
    isSuperAdmin: token.admin === true,
    ...(token.email ? { email: token.email, emailVerified: token.email_verified === true } : {}),
  }
}

function callable<T>(handler: Handler<T>, options: CallableOptions = {}) {
  // Не передаємо secrets: undefined - firebase-functions v7 від цього падає.
  const runtimeOptions = options.secrets ? { enforceAppCheck: ENFORCE_APP_CHECK, secrets: options.secrets } : { enforceAppCheck: ENFORCE_APP_CHECK }
  return onCall(
    runtimeOptions,
    async (request): Promise<T> => {
      const actor = actorOf(request)
      if (options.verified && (request.auth?.token as { email_verified?: boolean }).email_verified !== true) {
        throw new HttpsError('failed-precondition', 'Підтвердіть email, щоб виконати цю дію')
      }
      try {
        return await handler(defaultDeps(), actor, request.data)
      } catch (error) {
        if (!(error instanceof HttpsError)) logger.error('callable failed', { error: String(error) })
        throw error instanceof HttpsError ? error : new HttpsError('internal', 'Внутрішня помилка')
      }
    },
  )
}

const withKey = { secrets: [TOKEN_ENC_KEY] }

// ---------- Збори ----------
export const fundraiserCreate = callable(createFundraiser, { verified: true })
export const fundraiserUpdate = callable(updateFundraiser)
export const fundraiserSetStatus = callable((d, a, data) =>
  setFundraiserStatus(d, a, data as Parameters<typeof setFundraiserStatus>[2]),
)
export const fundraiserRecompute = callable((d, a, data) => recomputeFundraiser(d, a, data as { fid: string }))
export const participantSet = callable(setParticipantTerms)
export const fundraiserDeletePreview = callable(previewDeletion)
export const fundraiserDelete = callable(deleteFundraiser)
export const fundraiserRestore = callable(restoreFundraiser)

// ---------- Платежі й витрати ----------
export const paymentAdd = callable(addPayment, withKey)
export const paymentUpdate = callable(updatePayment)
export const paymentReject = callable(rejectPayment)
export const contributionAdd = callable(addContribution, withKey)
export const contributionReject = callable(rejectContribution)
export const expenseAdd = callable(addExpense)
export const expenseUpdate = callable(updateExpense)
export const expenseReject = callable(rejectExpense)

// ---------- Банки monobank ----------
export const jarList = callable(listJars)
export const jarAdd = callable(addJar, withKey)
export const jarRemove = callable(removeJar)
export const jarSetShow = callable(setJarShow, withKey)

// ---------- Telegram ----------
export const telegramSet = callable(setTelegram, withKey)
export const telegramTest = callable((d, a, data) => testTelegram(d, a, data as { fid: string }), withKey)

// ---------- Списки людей ----------
export const peopleListSave = callable(savePeopleList)
export const peopleListDelete = callable(deletePeopleList)

// ---------- Колекції ----------
export const collectionCreate = callable(createCollection, { verified: true })
export const collectionUpdate = callable(updateCollection)
export const collectionMembers = callable(setCollectionMembers)

// ---------- Банки колекцій ----------
export const collectionJarAdd = callable(addCollectionJar, withKey)
export const collectionJarRemove = callable(removeCollectionJar)
export const collectionJarShow = callable(setCollectionJarShow, withKey)
export const bankAllocate = callable(allocateBankItem, withKey)
export const bankItemDismiss = callable(dismissBankItem)
export const bankItemUndo = callable(undoBankAllocation)

// ---------- Учасники ----------
export const receiptClaim = callable(claimReceipt)
export const memberRevoke = callable(revokeMember)
export const memberAssign = callable(assignMember)
export const membershipAdd = callable(addMembership)
export const membershipRemove = callable(removeMembership)

// ---------- Товариства ----------
export const profileNickSet = callable(setProfileNick)
export const societyCreate = callable(createSociety, { verified: true })
export const societyRename = callable(renameSociety)
export const societyAddNames = callable(addSocietyNames)
export const societyRemoveSlot = callable(removeSocietySlot)
export const societyNickSet = callable(setSocietyNick)
export const societyLeave = callable(leaveSociety)
export const societyQr = callable(createSocietyQr)
export const societySlotInvite = callable(createSlotInvite)
export const societyAttachFund = callable(attachFundraiser)
export const societyDetachFund = callable(detachFundraiser)
export const societyReceiptConfirm = callable(confirmByReceipt)
export const societyJoinPreview = callable(previewSocietyJoin)
export const societyJoin = callable(joinSociety)
export const societyInviteAccounts = callable(inviteAccounts)
export const societyInviteEmail = callable(inviteByEmail, withKey)
export const societySyncInvites = callable((d, a) => syncEmailInvites(d, a), withKey)
export const societyInboxAccept = callable(acceptInbox, withKey)
export const societyInboxDecline = callable(declineInbox, withKey)

// ---------- Покупки й баланс у товаристві ----------
export const societyNet = callable(netSociety)
export const purchaseAdd = callable(addPurchase)
export const purchaseUpdate = callable(updatePurchase)
export const purchaseCancel = callable(cancelPurchase)
export const settleMarkReceived = callable(settleReceived)
export const settleMarkPaid = callable(settlePaid)
export const settleCreateQr = callable(settleQr)
export const settleShowPreview = callable(settlePreview)
export const settleApprove = callable(settleConfirm)
export const settleApproveQr = callable(settleConfirmQr)
export const settleDecline = callable(settleReject)
export const settleWithdraw = callable(settleCancel)
export const societyAcceptSet = callable(setAutoAcceptance)

// ---------- Голосування + збір ----------
export const voteCreate = callable(createVote)
export const voteCast = callable(castVote)
export const voteMark = callable(markVote)
export const voteCancel = callable(cancelVote)
export const voteFundCreate = callable(createVoteFund)

// ---------- Модерація ----------
export const reportSubmit = callable(submitReport, { verified: true })
export const adminResolveReport = callable((d, a, data) => resolveReport(d, a, data as { rid: string }))
export const adminBlockFundraiser = callable((d, a, data) =>
  blockFundraiser(d, a, data as Parameters<typeof blockFundraiser>[2]),
)
export const adminFundraiserDelete = callable(adminDeleteFundraiser)
export const adminBlockUser = callable((d, a, data) => blockUser(d, a, data as Parameters<typeof blockUser>[2]))
export const adminUserList = callable(listUsersForAdmin)
export const adminUserCounts = callable(countUsersForAdmin)
export const adminUserDetail = callable(userDetailForAdmin)
export const adminUserSignOut = callable(signOutUserForAdmin)

// ---------- Планове опитування банок ----------
export const pollJars = onSchedule(
  {
    schedule: 'every 2 minutes',
    timeoutSeconds: 300,
    maxInstances: 1,
    retryCount: 0,
    secrets: [TOKEN_ENC_KEY],
  },
  async () => {
    const result = await pollDueJars(defaultDeps())
    if (result.polled > 0) logger.info('pollJars', result)
  },
)

// ---------- Щоденне обслуговування: стирання кошика й автоприбирання порожніх зборів ----------
export const dailyHousekeeping = onSchedule(
  {
    schedule: 'every day 03:30',
    timeZone: 'Europe/Kyiv',
    timeoutSeconds: 540,
    maxInstances: 1,
    retryCount: 0,
  },
  async () => {
    const deps = defaultDeps()
    const result = await housekeeping(deps)
    if (result.purged > 0 || result.moved > 0) logger.info('housekeeping', result)
    await purgeExpiredInvites(deps)
  },
)

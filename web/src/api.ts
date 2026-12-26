import { httpsCallable } from 'firebase/functions'
import type {
  FundraiserCreateInput,
  FundraiserDoc,
  FundraiserUpdateInput,
  PaymentInput,
  PaymentUpdateInput,
  ExpenseInput,
  ExpenseUpdateInput,
  TelegramInput,
  CollectionCreateInput,
  CollectionUpdateInput,
  JarAddInput,
  JarShowInput,
  ParticipantTermsInput,
  ContributionAddInput,
  BankAllocateInput,
  CollectionJarAddInput,
  PeopleListSaveInput,
  SocietyCreateInput,
  SocietyInviteAccountsInput,
  SocietyOffer,
  PurchaseInput,
  SettlementPreview,
  SocietyPreview,
  VoteChoice,
  AdminUserCounts,
  AdminUserDetail,
  AdminUsersPage,
} from '@zbyraika/shared'
import { functions } from './firebase'
import { AppError, toAppError } from './lib/errors'

export { AppError, toAppError }

function callable<I, O>(name: string) {
  return async (data: I): Promise<O> => {
    try {
      return (await httpsCallable<I, O>(functions, name)(data)).data
    } catch (error) {
      throw toAppError(error)
    }
  }
}

/** Відповідь `fundraiserDeletePreview`: що станеться, якщо видалити збір. */
export interface DeletionPreview {
  status: FundraiserDoc['status']
  level: 'empty' | 'trial' | 'serious'
  reasons: string[]
  blockers: string[]
  retentionDays: number
  canDelete: boolean
  deletion: FundraiserDoc['deletion'] | null
}

export interface MonobankJar {
  id: string
  title: string
  balance: number
  goal: number | null
}

export const api = {
  fundraiserCreate: callable<FundraiserCreateInput | Record<string, unknown>, { fid: string }>('fundraiserCreate'),
  fundraiserUpdate: callable<FundraiserUpdateInput | { fid: string; patch: Record<string, unknown> }, { status: FundraiserDoc['status'] }>('fundraiserUpdate'),
  fundraiserSetStatus: callable<{ fid: string; status: 'active' | 'completed' }, { status: FundraiserDoc['status'] }>('fundraiserSetStatus'),
  paymentAdd: callable<Omit<PaymentInput, 'donor' | 'note'> & Partial<Pick<PaymentInput, 'donor' | 'note'>>, { pid: string; receiptCode: string }>('paymentAdd'),
  paymentUpdate: callable<PaymentUpdateInput, { receiptCode: string | null }>('paymentUpdate'),
  paymentReject: callable<{ fid: string; pid: string }, { ok: true }>('paymentReject'),
  contributionAdd: callable<
    Omit<ContributionAddInput, 'donor' | 'note'> & Partial<Pick<ContributionAddInput, 'donor' | 'note'>>,
    { id: string; receiptCode: string; payments: Record<string, string> }
  >('contributionAdd'),
  contributionReject: callable<{ id: string }, { ok: true }>('contributionReject'),
  expenseAdd: callable<Omit<ExpenseInput, 'description' | 'links'> & Partial<Pick<ExpenseInput, 'description' | 'links'>>, { eid: string }>('expenseAdd'),
  expenseUpdate: callable<ExpenseUpdateInput, { ok: true }>('expenseUpdate'),
  expenseReject: callable<{ fid: string; eid: string }, { ok: true }>('expenseReject'),
  jarList: callable<{ token: string }, { jars: MonobankJar[] }>('jarList'),
  jarAdd: callable<Omit<JarAddInput, 'pollMinutes'> & { pollMinutes?: number }, { jarId: string }>('jarAdd'),
  jarRemove: callable<{ fid: string; jarId: string }, { ok: true }>('jarRemove'),
  jarSetShow: callable<JarShowInput, { ok: true }>('jarSetShow'),
  fundraiserDeletePreview: callable<{ fid: string }, DeletionPreview>('fundraiserDeletePreview'),
  fundraiserDelete: callable<{ fid: string; confirmTitle?: string }, { status: FundraiserDoc['status']; purgeAt: number | null }>('fundraiserDelete'),
  fundraiserRestore: callable<{ fid: string }, { status: FundraiserDoc['status'] }>('fundraiserRestore'),
  adminFundraiserDelete: callable<{ fid: string; reason: string }, { status: FundraiserDoc['status']; purgeAt: number | null }>('adminFundraiserDelete'),
  participantSet: callable<ParticipantTermsInput, { ok: true }>('participantSet'),
  peopleListSave: callable<PeopleListSaveInput, { id: string }>('peopleListSave'),
  peopleListDelete: callable<{ id: string }, { ok: true }>('peopleListDelete'),
  telegramSet: callable<Omit<TelegramInput, 'botToken'> & { botToken?: string }, { hasToken: boolean }>('telegramSet'),
  telegramTest: callable<{ fid: string }, { ok: boolean; description?: string }>('telegramTest'),
  collectionCreate: callable<CollectionCreateInput, { cid: string }>('collectionCreate'),
  collectionUpdate: callable<CollectionUpdateInput, { ok: true }>('collectionUpdate'),
  collectionMembers: callable<{ cid: string; add?: string[]; remove?: string[] }, { added: string[]; removed: string[] }>('collectionMembers'),
  collectionJarAdd: callable<Omit<CollectionJarAddInput, 'pollMinutes'> & { pollMinutes?: number }, { jarId: string }>('collectionJarAdd'),
  collectionJarRemove: callable<{ cid: string; jarId: string }, { ok: true }>('collectionJarRemove'),
  collectionJarShow: callable<{ cid: string; jarId: string; show: 'hidden' | 'public' }, { ok: true }>('collectionJarShow'),
  bankAllocate: callable<
    Omit<BankAllocateInput, 'donor' | 'note'> & Partial<Pick<BankAllocateInput, 'donor' | 'note'>>,
    { ok: true; contributionId?: string; receiptCode?: string }
  >('bankAllocate'),
  bankItemDismiss: callable<{ cid: string; itemId: string; dismissed: boolean }, { ok: true }>('bankItemDismiss'),
  bankItemUndo: callable<{ cid: string; itemId: string }, { ok: true }>('bankItemUndo'),
  membershipAdd: callable<{ fid: string }, { fid: string; source: 'joined' | 'manual'; added: boolean }>('membershipAdd'),
  membershipRemove: callable<{ fid: string }, { ok: true; left: boolean }>('membershipRemove'),
  receiptClaim: callable<{ code: string }, { fid: string; joined: boolean; fids: string[]; offer: SocietyOffer | null }>('receiptClaim'),
  societyReceiptConfirm: callable<{ code: string; nick?: string }, { sid: string; key: string }>('societyReceiptConfirm'),
  memberRevoke: callable<{ fid: string; uid: string }, { ok: true }>('memberRevoke'),
  memberAssign: callable<{ fid: string; uid: string; participantKey?: string | null; participantName?: string | null }, { ok: true }>('memberAssign'),
  reportSubmit: callable<{ targetId: string; reason: string }, { rid: string }>('reportSubmit'),
  adminResolveReport: callable<{ rid: string }, { ok: true }>('adminResolveReport'),
  adminBlockFundraiser: callable<{ fid: string; blocked: boolean; reason?: string }, { status: string }>('adminBlockFundraiser'),
  adminBlockUser: callable<{ uid: string; blocked: boolean; blockFundraisers?: boolean }, { affectedFundraisers: number }>('adminBlockUser'),
  adminUserList: callable<{ pageToken?: string }, AdminUsersPage>('adminUserList'),
  adminUserCounts: callable<{ uids: string[] }, { counts: AdminUserCounts[] }>('adminUserCounts'),
  adminUserDetail: callable<{ uid: string }, AdminUserDetail>('adminUserDetail'),
  adminUserSignOut: callable<{ uid: string }, { ok: true }>('adminUserSignOut'),
  profileNickSet: callable<{ nick: string }, { nick: string }>('profileNickSet'),
  societyCreate: callable<Omit<SocietyCreateInput, 'names'> & { names?: string[] }, { sid: string; key: string }>('societyCreate'),
  societyRename: callable<{ sid: string; title: string }, { ok: true }>('societyRename'),
  societyAddNames: callable<{ sid: string; names: string[] }, { keys: string[] }>('societyAddNames'),
  societyRemoveSlot: callable<{ sid: string; key: string }, { ok: true }>('societyRemoveSlot'),
  societyNickSet: callable<{ sid: string; nick: string }, { nick: string }>('societyNickSet'),
  societyLeave: callable<{ sid: string }, { dissolved: boolean }>('societyLeave'),
  societyQr: callable<{ sid: string }, { token: string; expiresAt: number }>('societyQr'),
  societySlotInvite: callable<{ sid: string; key: string }, { token: string }>('societySlotInvite'),
  societyAttachFund: callable<{ sid: string; fid: string }, { ok: true }>('societyAttachFund'),
  societyDetachFund: callable<{ fid: string }, { ok: true }>('societyDetachFund'),
  societyJoinPreview: callable<{ token: string }, SocietyPreview>('societyJoinPreview'),
  societyJoin: callable<{ token: string; nick?: string; claimKey?: string | null }, { sid: string; key: string; already: boolean }>('societyJoin'),
  societyInviteAccounts: callable<SocietyInviteAccountsInput, { invited: number }>('societyInviteAccounts'),
  societyInviteEmail: callable<{ sid: string; email: string; nick: string }, { key: string | null }>('societyInviteEmail'),
  societySyncInvites: callable<Record<string, never>, { added: number }>('societySyncInvites'),
  societyInboxAccept: callable<{ id: string; nick?: string }, { sid: string; key: string }>('societyInboxAccept'),
  societyInboxDecline: callable<{ id: string }, { ok: true }>('societyInboxDecline'),
  societyNet: callable<{ sid: string }, { ok: true }>('societyNet'),
  purchaseAdd: callable<Omit<PurchaseInput, 'paidAt'> & { paidAt?: number }, { pid: string }>('purchaseAdd'),
  purchaseUpdate: callable<Omit<PurchaseInput, 'paidAt'> & { pid: string; paidAt?: number }, { ok: true }>('purchaseUpdate'),
  purchaseCancel: callable<{ sid: string; pid: string }, { ok: true }>('purchaseCancel'),
  settleReceived: callable<{ sid: string; from: string; amount: number; fid?: string }, { id: string }>('settleMarkReceived'),
  settlePaid: callable<{ sid: string; to: string; amount: number; fid?: string }, { id: string; applied: boolean }>('settleMarkPaid'),
  settleQr: callable<{ sid: string; to: string; amount: number; fid?: string }, { id: string; token: string; expiresAt: number }>('settleCreateQr'),
  settlePreview: callable<{ token: string }, SettlementPreview>('settleShowPreview'),
  settleConfirm: callable<{ sid: string; id: string }, { ok: true }>('settleApprove'),
  settleConfirmQr: callable<{ token: string }, { sid: string }>('settleApproveQr'),
  settleReject: callable<{ sid: string; id: string }, { ok: true }>('settleDecline'),
  settleCancel: callable<{ sid: string; id: string }, { ok: true }>('settleWithdraw'),
  societyAcceptSet: callable<{ sid: string; autoAccept: boolean }, { autoAccept: boolean; applied: number }>('societyAcceptSet'),
  voteCreate: callable<{ hostId: string; title: string; description?: string; total: number; closesAt: number }, { vid: string }>('voteCreate'),
  voteCast: callable<{ hostId: string; vid: string; choice: VoteChoice }, { choice: VoteChoice }>('voteCast'),
  voteMark: callable<{ hostId: string; vid: string; key: string; choice: VoteChoice }, { ok: true }>('voteMark'),
  voteCancel: callable<{ hostId: string; vid: string }, { ok: true }>('voteCancel'),
  voteFundCreate: callable<{ hostId: string; vid: string }, { fid: string; created: boolean }>('voteFundCreate'),
}

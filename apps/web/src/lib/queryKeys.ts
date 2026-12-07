export const queryKeys = {
  // Application & User Session
  publicConfig: () => ['publicConfig'] as const,
  userProfile: (userId?: string | null) => ['auth', 'me', userId || 'anon'] as const,
  wallet: (userId?: string | null) => ['wallet', userId || 'anon'] as const,
  activeHold: (userId?: string | null) => ['activeHold', userId || 'anon'] as const,
  notifications: (scope: string = 'customer') => ['notifications', scope] as const,

  // Lotteries & Numbers
  lotteriesRoot: () => ['lotteries'] as const,
  openLotteries: () => ['lotteries', 'open'] as const,
  lotteryDetail: (lotteryId: string) => ['lottery', lotteryId] as const,
  numbersSummary: (lotteryId: string) => ['lottery', lotteryId, 'numbers'] as const,
  lotteryDraws: (lotteryId: string) => ['draws', 'public', lotteryId] as const,
  winners: (lotteryId?: string) =>
    lotteryId ? (['winners', lotteryId] as const) : (['winners'] as const),

  // Purchases & Payments
  ticketsRoot: () => ['tickets'] as const,
  myTickets: (userId?: string | null) => ['tickets', 'my', userId || 'anon'] as const,
  reservationsRoot: () => ['reservations'] as const,
  myReservations: (userId?: string | null, limit = 50, offset = 0) =>
    ['reservations', 'my', userId || 'anon', { limit, offset }] as const,
  reservationDetail: (reservationId: string) => ['reservation', reservationId] as const,

  // Admin Datasets
  admin: {
    all: () => ['admin'] as const,
    overview: () => ['admin', 'overview'] as const,
    lotteriesRoot: () => ['admin', 'lotteries'] as const,
    lotteries: (statusFilter = 'ALL') => ['admin', 'lotteries', { statusFilter }] as const,
    submissionsRoot: () => ['admin', 'submissions'] as const,
    submissions: (status?: string, lotteryId?: string, page = 1, limit = 25) =>
      ['admin', 'submissions', { status: status || 'ALL', lotteryId: lotteryId || '', page, limit }] as const,
    inventoryRoot: (lotteryId?: string) =>
      lotteryId ? (['admin', 'inventory', lotteryId] as const) : (['admin', 'inventory'] as const),
    inventory: (lotteryId: string, status = 'ALL', search = '') =>
      ['admin', 'inventory', lotteryId, { status, search }] as const,
    customersRoot: () => ['admin', 'customers'] as const,
    customers: (params?: { search?: string; status?: string; sortBy?: string; sortOrder?: string }) =>
      ['admin', 'customers', params || {}] as const,
    customerDetail: (customerId: string) => ['admin', 'customer', customerId] as const,
    reservationsRoot: () => ['admin', 'reservations'] as const,
    reservations: (status = 'ALL', search = '') =>
      ['admin', 'reservations', { status, search }] as const,
    outboxRoot: () => ['admin', 'outbox'] as const,
    outbox: (limit = 50, offset = 0) => ['admin', 'outbox', { limit, offset }] as const,
    auditLogsRoot: () => ['admin', 'auditLogs'] as const,
    auditLogs: (params?: Record<string, unknown>) => ['admin', 'auditLogs', params || {}] as const,
    refundsRoot: () => ['admin', 'refunds'] as const,
    refunds: (status = 'ALL', lotteryId = '', limit = 50, offset = 0) =>
      ['admin', 'refunds', { status, lotteryId, limit, offset }] as const,
    drawsRoot: () => ['admin', 'draws'] as const,
    draws: (lotteryId: string) => ['admin', 'draws', lotteryId] as const,
    commitments: (lotteryId: string) => ['admin', 'commitments', lotteryId] as const,
    users: () => ['admin', 'users'] as const,
    settings: () => ['admin', 'settings'] as const,
  },
};

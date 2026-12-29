import { describe, expect, it } from 'vitest'
import type { Transaction } from '@/types'
import { position } from './positions'

const txn = (id: string, type: 'buy' | 'sell', date: string, quantity: number, price: number, fee = 0): Transaction => ({
  id,
  holdingId: 'h1',
  type,
  date,
  quantity,
  price,
  fee,
})

describe('position (same-day ordering)', () => {
  it('applies same-day buy before sell even when sell appears first in input', () => {
    const p = position([txn('s1', 'sell', '2026-12-29', 100, 1100, 1000), txn('b1', 'buy', '2026-12-29', 100, 1000, 1000)])
    expect(p.quantity).toBe(0)
    expect(p.realizedPnl).toBe(8000)
  })
})

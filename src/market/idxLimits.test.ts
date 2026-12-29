import { describe, expect, it } from 'vitest'
import { araAmount, arbAmount, arbCheck, idxTickSize, roundIdxTick } from './idxLimits'

describe('IDX price limits', () => {
  it('ARB is Rp1 up to Rp14, then 7%', () => {
    expect(arbAmount(10)).toBe(1)
    expect(arbAmount(14)).toBe(1)
    expect(arbAmount(1000)).toBeCloseTo(70)
  })
  it('ARA tiers', () => {
    expect(araAmount(100)).toBeCloseTo(35)
    expect(araAmount(1000)).toBeCloseTo(250)
    expect(araAmount(10000)).toBeCloseTo(2000)
  })
  it('a stop within one ARB is fine; a deeper one needs several limit-down days', () => {
    expect(arbCheck(1000, 950, '2026-11-17')).toMatchObject({ beyond: false, days: 1, expired: false })
    const deep = arbCheck(1000, 850, '2026-11-17')
    expect(deep.beyond).toBe(true)
    expect(deep.days).toBe(3) // 1000 → 930 → 864.9 → 804.4
  })
  it('flags expired limits', () => expect(arbCheck(1000, 950, '2027-01-02').expired).toBe(true))
  it('rounds prices to official IDX fraksi harga tick sizes', () => {
    expect(idxTickSize(150)).toBe(1)
    expect(idxTickSize(350)).toBe(2)
    expect(idxTickSize(1200)).toBe(5)
    expect(idxTickSize(3500)).toBe(10)
    expect(idxTickSize(8500)).toBe(25)
    expect(roundIdxTick(351, 'down')).toBe(350)
    expect(roundIdxTick(351, 'up')).toBe(352)
    expect(roundIdxTick(1234, 'nearest')).toBe(1235)
    expect(roundIdxTick(4813, 'down')).toBe(4810)
    expect(roundIdxTick(8514, 'nearest')).toBe(8525)
    expect(roundIdxTick(8514, 'down')).toBe(8500)
  })
})

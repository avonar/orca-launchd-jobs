import { calendars, type Config, type Calendar } from './model.ts'

// A bit per minute lets overlapping calendar entries count as a single trigger.
function minutes({ Hour, Minute }: Calendar) {
  const hour = Minute == null ? (1n << 60n) - 1n : 1n << BigInt(Minute)
  if (Hour != null) return hour << BigInt(60 * Hour)
  let mask = 0n
  for (let h = 0; h < 24; h++) mask |= hour << BigInt(60 * h)
  return mask
}

// Average calendar frequency across the Gregorian leap-year cycle.
const monthDays = [31, 28.2425, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
export function runsPerDay(c: Config) {
  const interval = c.StartInterval ? 86400 / c.StartInterval : 0
  const rules = calendars(c)
  if (!rules.length) return interval
  const masks = rules.map(minutes)
  const counts = new Map<bigint, number>([[0n, 0]])
  let total = 0
  for (const [month, length] of monthDays.entries()) {
    for (let day = 1; day <= Math.ceil(length); day++) {
      const week = Array<bigint>(7).fill(0n)
      for (const [index, rule] of rules.entries()) {
        if (rule.Month != null && rule.Month !== month + 1) continue
        if (rule.Day === day || (rule.Day == null && rule.Weekday == null)) {
          for (let i = 0; i < 7; i++) week[i] |= masks[index]
        } else if (rule.Weekday != null) {
          week[rule.Weekday % 7] |= masks[index]
        }
      }
      const weight = Math.min(1, length - day + 1)
      for (const mask of week) {
        if (!counts.has(mask)) counts.set(mask, mask.toString(2).replaceAll('0', '').length)
        total += counts.get(mask)! * weight
      }
    }
  }
  return interval + total / (365.2425 * 7)
}

import { describe, it, expect } from 'vitest'
import {
  RECIPES,
  KINDS,
  computeSchedule,
  defaultFinishTime,
  planForRecipe,
  nudgeDuration,
  effectiveDuration,
  durationLabel,
  rangeLabel,
  matchesQuery,
  currentStepIndex,
  nextStepTime,
  recipeTotalMinutes,
  sortRecipes,
  loadSortMode,
  persistSortMode,
  SORT_KEY,
  SYNC_KEY,
  emptySyncMeta,
  readSyncMeta,
  writeSyncMeta,
  clearSyncMeta,
  tokenValid,
  decideSync,
  conflictWinner,
  buildSyncPayload,
  parseSyncPayload,
  mergeSyncState,
} from './scheduler.js'

const FINISH = new Date('2025-01-15T10:00:00')

describe('RECIPES', () => {
  it('exports 20 recipes', () => {
    expect(RECIPES).toHaveLength(20)
  })

  it('every recipe has required fields', () => {
    for (const r of RECIPES) {
      expect(r.id).toBeTruthy()
      expect(r.name).toBeTruthy()
      expect(Array.isArray(r.steps)).toBe(true)
      expect(r.steps.length).toBeGreaterThan(0)
    }
  })

  it('every recipe has a valid idealFinish', () => {
    for (const r of RECIPES) {
      expect(r.idealFinish).toBeTruthy()
      expect(r.idealFinish.hour).toBeGreaterThanOrEqual(0)
      expect(r.idealFinish.hour).toBeLessThanOrEqual(23)
      expect(r.idealFinish.minute).toBeGreaterThanOrEqual(0)
      expect(r.idealFinish.minute).toBeLessThanOrEqual(59)
    }
  })

  it('every step has title, dur, and kind', () => {
    for (const r of RECIPES) {
      for (const s of r.steps) {
        expect(typeof s.title).toBe('string')
        expect(typeof s.dur).toBe('number')
        expect(s.dur).toBeGreaterThan(0)
        expect(Object.keys(KINDS)).toContain(s.kind)
      }
    }
  })

  it('flexible steps have consistent min/max/step', () => {
    for (const r of RECIPES) {
      for (const s of r.steps) {
        if (s.min != null) {
          expect(s.min).toBeLessThanOrEqual(s.dur)
          expect(s.dur).toBeLessThanOrEqual(s.max)
          expect(s.step).toBeGreaterThan(0)
        }
      }
    }
  })
})

describe('computeSchedule', () => {
  const recipe = RECIPES.find(r => r.id === 'sauerteig') // Sauerteigbrot

  it('finish time matches the requested finish', () => {
    const result = computeSchedule(recipe, FINISH)
    expect(result.finishAt).toBe(FINISH)
  })

  it('last step ends at finish time', () => {
    const { steps } = computeSchedule(recipe, FINISH)
    expect(steps.at(-1).end.getTime()).toBe(FINISH.getTime())
  })

  it('each step starts where the previous one ends', () => {
    const { steps } = computeSchedule(recipe, FINISH)
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i].start.getTime()).toBe(steps[i - 1].end.getTime())
    }
  })

  it('step duration matches end - start', () => {
    const { steps } = computeSchedule(recipe, FINISH)
    for (const s of steps) {
      const diff = (s.end.getTime() - s.start.getTime()) / 60000
      expect(diff).toBe(s.dur)
    }
  })

  it('startAt equals first step start', () => {
    const result = computeSchedule(recipe, FINISH)
    expect(result.startAt.getTime()).toBe(result.steps[0].start.getTime())
  })

  it('totalMinutes is the sum of all step durations', () => {
    const result = computeSchedule(recipe, FINISH)
    const sum = result.steps.reduce((a, s) => a + s.dur, 0)
    expect(result.totalMinutes).toBe(sum)
  })

  it('applies overrides to flexible steps', () => {
    const stepIndex = 1 // Vorteig gären lassen — flexible
    const override = 600
    const { steps } = computeSchedule(recipe, FINISH, { [stepIndex]: override })
    expect(steps[stepIndex].dur).toBe(override)
  })

  it('clamps overrides to step min/max', () => {
    const stepIndex = 1
    const { min, max } = recipe.steps[stepIndex]
    const { steps: stepsUnder } = computeSchedule(recipe, FINISH, { [stepIndex]: min - 60 })
    expect(stepsUnder[stepIndex].dur).toBe(min)
    const { steps: stepsOver } = computeSchedule(recipe, FINISH, { [stepIndex]: max + 60 })
    expect(stepsOver[stepIndex].dur).toBe(max)
  })
})

describe('defaultFinishTime', () => {
  it('targets the recipe idealFinish hour/minute when far enough in the future', () => {
    const recipe = RECIPES.find(r => r.id === 'sauerteig') // sauerteig, idealFinish 09:45
    const now = new Date(2026, 6, 15, 6, 0, 0, 0) // Wed 06:00, plenty of lead time
    const result = defaultFinishTime(recipe, now)
    expect(result.getHours()).toBe(recipe.idealFinish.hour)
    expect(result.getMinutes()).toBe(recipe.idealFinish.minute)
  })

  it('leaves enough lead time for the full recipe plus buffer', () => {
    const recipe = RECIPES.find(r => r.id === 'sauerteig')
    const now = new Date()
    const total = recipe.steps.reduce((a, s) => a + s.dur, 0)
    const result = defaultFinishTime(recipe, now)
    expect(result.getTime()).toBeGreaterThanOrEqual(now.getTime() + total * 60000)
  })

  it('rolls forward a day when today\'s slot has already passed', () => {
    const recipe = RECIPES.find(r => r.id === 'lievito-madre-broetchen') // ~13h, idealFinish 09:15
    const now = new Date(2026, 6, 15, 13, 0, 0, 0) // Wed 13:00, just past today's 09:15 slot
    const result = defaultFinishTime(recipe, now)
    expect(result.getDate()).toBe(now.getDate() + 1)
    expect(result.getHours()).toBe(9)
    expect(result.getMinutes()).toBe(15)
  })

  it('rolls forward multiple days for a very long recipe', () => {
    const recipe = RECIPES.find(r => r.id === 'walliser-roggenbrot') // ~34h, idealFinish 20:00
    const now = new Date(2026, 6, 15, 8, 0, 0, 0) // Wed 08:00 — even tomorrow's slot is a few minutes short
    const result = defaultFinishTime(recipe, now)
    expect(result.getDate()).toBe(now.getDate() + 2)
    expect(result.getHours()).toBe(20)
    expect(result.getMinutes()).toBe(0)
  })

  it('falls back to now + total duration + slack, rounded to a whole hour, when idealFinish is absent', () => {
    const recipe = { ...RECIPES.find(r => r.id === 'sauerteig'), idealFinish: undefined }
    const total = recipe.steps.reduce((a, s) => a + s.dur, 0)
    const result = defaultFinishTime(recipe, FINISH)
    expect(result.getMinutes()).toBe(0)
    expect(result.getSeconds()).toBe(0)
    expect(result.getTime()).toBeGreaterThan(FINISH.getTime() + total * 60000)
  })
})

describe('planForRecipe', () => {
  const recipe = RECIPES.find(r => r.id === 'sauerteig') // idealFinish 09:45
  const now = new Date(2026, 6, 15, 6, 0, 0, 0)

  it('restores the saved bake of a saved recipe', () => {
    const target = new Date(2026, 6, 20, 18, 0, 0, 0).getTime()
    const saved = { [recipe.id]: { target, overrides: { 1: 90 } } }
    const plan = planForRecipe(saved, recipe, now)
    expect(plan.finishAt.getTime()).toBe(target)
    expect(plan.overrides).toEqual({ 1: 90 })
  })

  it('copies the saved overrides instead of sharing the stored object', () => {
    const saved = { [recipe.id]: { target: now.getTime(), overrides: { 1: 90 } } }
    const plan = planForRecipe(saved, recipe, now)
    plan.overrides[1] = 120
    expect(saved[recipe.id].overrides).toEqual({ 1: 90 })
  })

  it('resets an unsaved recipe to its ideal finish time with no overrides', () => {
    const plan = planForRecipe({}, recipe, now)
    expect(plan.finishAt.getHours()).toBe(recipe.idealFinish.hour)
    expect(plan.finishAt.getMinutes()).toBe(recipe.idealFinish.minute)
    expect(plan.overrides).toEqual({})
  })

  it('resets an unsaved recipe even while other recipes are saved', () => {
    const other = RECIPES.find(r => r.id !== recipe.id)
    const saved = { [other.id]: { target: now.getTime(), overrides: { 0: 30 } } }
    const plan = planForRecipe(saved, recipe, now)
    expect(plan.finishAt.getTime()).toBe(defaultFinishTime(recipe, now).getTime())
    expect(plan.overrides).toEqual({})
  })
})

describe('nudgeDuration', () => {
  const recipe = RECIPES.find(r => r.id === 'sauerteig')
  const stepIndex = 1 // flexible step

  it('increases duration by step amount when dir=+1', () => {
    const { dur, step } = recipe.steps[stepIndex]
    const result = nudgeDuration(recipe, {}, stepIndex, +1)
    expect(result[stepIndex]).toBe(dur + step)
  })

  it('decreases duration by step amount when dir=-1', () => {
    const { dur, step } = recipe.steps[stepIndex]
    const result = nudgeDuration(recipe, {}, stepIndex, -1)
    expect(result[stepIndex]).toBe(dur - step)
  })

  it('clamps at max', () => {
    const { max } = recipe.steps[stepIndex]
    const result = nudgeDuration(recipe, { [stepIndex]: max }, stepIndex, +1)
    expect(result[stepIndex]).toBe(max)
  })

  it('clamps at min', () => {
    const { min } = recipe.steps[stepIndex]
    const result = nudgeDuration(recipe, { [stepIndex]: min }, stepIndex, -1)
    expect(result[stepIndex]).toBe(min)
  })

  it('does not mutate the original overrides', () => {
    const overrides = { 0: 60 }
    nudgeDuration(recipe, overrides, stepIndex, +1)
    expect(overrides[stepIndex]).toBeUndefined()
  })

  it('ignores non-flexible steps', () => {
    const overrides = {}
    const result = nudgeDuration(recipe, overrides, 0, +1) // step 0 has no min
    expect(result).toBe(overrides)
  })
})

describe('effectiveDuration', () => {
  const flexible = RECIPES.find(r => r.id === 'sauerteig').steps[1] // has min/max
  const fixed = RECIPES.find(r => r.id === 'sauerteig').steps[0]    // no min/max

  it('returns step.dur for fixed steps regardless of override', () => {
    expect(effectiveDuration(fixed, 999)).toBe(fixed.dur)
  })

  it('returns override when within range', () => {
    expect(effectiveDuration(flexible, flexible.min + 30)).toBe(flexible.min + 30)
  })

  it('returns step.dur when override is null', () => {
    expect(effectiveDuration(flexible, null)).toBe(flexible.dur)
  })

  it('clamps to min', () => {
    expect(effectiveDuration(flexible, flexible.min - 1)).toBe(flexible.min)
  })

  it('clamps to max', () => {
    expect(effectiveDuration(flexible, flexible.max + 1)).toBe(flexible.max)
  })
})

describe('durationLabel', () => {
  it('formats minutes only when under 60', () => {
    expect(durationLabel(45)).toBe('45 Min')
  })

  it('formats whole hours', () => {
    expect(durationLabel(120)).toBe('2 Std')
  })

  it('formats hours and minutes', () => {
    expect(durationLabel(90)).toBe('1 Std 30 Min')
  })
})

describe('rangeLabel', () => {
  it('returns empty string for fixed steps', () => {
    expect(rangeLabel(RECIPES.find(r => r.id === 'sauerteig').steps[0])).toBe('')
  })

  it('formats hour ranges', () => {
    const step = RECIPES.find(r => r.id === 'sauerteig').steps[1] // 480–840 min = 8–14 Std
    expect(rangeLabel(step)).toBe('8 Std–14 Std')
  })

  it('formats minute ranges', () => {
    const step = RECIPES.find(r => r.id === '4-stunden-saatenbrot-mit-karotten').steps[3] // Stückgare: 40–50 min
    expect(rangeLabel(step)).toBe('40–50 Min')
  })
})

describe('currentStepIndex', () => {
  const recipe = RECIPES.find(r => r.id === 'sauerteig') // Sauerteigbrot
  const { steps } = computeSchedule(recipe, FINISH)

  it('returns 0 when now is before the first step starts', () => {
    const before = new Date(steps[0].start.getTime() - 60000)
    expect(currentStepIndex(steps, before)).toBe(0)
  })

  it('returns the step whose start/end window contains now', () => {
    const midStep = 2
    const inside = new Date((steps[midStep].start.getTime() + steps[midStep].end.getTime()) / 2)
    expect(currentStepIndex(steps, inside)).toBe(midStep)
  })

  it('returns the next step exactly at a boundary (end is exclusive)', () => {
    expect(currentStepIndex(steps, steps[0].end)).toBe(1)
  })

  it('returns the last step once the whole bake is past finish', () => {
    const after = new Date(steps.at(-1).end.getTime() + 60000)
    expect(currentStepIndex(steps, after)).toBe(steps.length - 1)
  })

  it('defaults to the current time when now is omitted', () => {
    expect(() => currentStepIndex(steps)).not.toThrow()
  })
})

describe('nextStepTime', () => {
  const recipe = RECIPES.find(r => r.id === 'sauerteig') // Sauerteigbrot
  const { steps } = computeSchedule(recipe, FINISH)

  it('returns the first step\'s start when the bake has not started yet', () => {
    const before = new Date(steps[0].start.getTime() - 60000)
    expect(nextStepTime(steps, before)).toEqual(steps[0].start)
  })

  it('returns the end of the in-progress step, i.e. the following step\'s start', () => {
    const midStep = 2
    const inside = new Date((steps[midStep].start.getTime() + steps[midStep].end.getTime()) / 2)
    expect(nextStepTime(steps, inside)).toEqual(steps[midStep].end)
    expect(nextStepTime(steps, inside)).toEqual(steps[midStep + 1].start)
  })

  it('returns the finish time while the last step is in progress', () => {
    const lastStep = steps.length - 1
    const inside = new Date((steps[lastStep].start.getTime() + steps[lastStep].end.getTime()) / 2)
    expect(nextStepTime(steps, inside)).toEqual(steps[lastStep].end)
  })
})

describe('matchesQuery', () => {
  const recipe = RECIPES.find(r => r.id === 'sauerteig') // Sauerteigbrot - wie vom Bäcker

  it('matches everything for an empty query', () => {
    expect(matchesQuery(recipe, '')).toBe(true)
  })

  it('matches everything for a whitespace-only query', () => {
    expect(matchesQuery(recipe, '   ')).toBe(true)
  })

  it('matches on the recipe name, case-insensitively', () => {
    expect(matchesQuery(recipe, 'SAUERTEIGBROT')).toBe(true)
  })

  it('matches on a word that only appears in the subtitle', () => {
    expect(matchesQuery(recipe, 'Kruste')).toBe(true)
  })

  it('requires every word to match (AND semantics)', () => {
    expect(matchesQuery(recipe, 'Kruste zzzznotfound')).toBe(false)
  })

  it('matches when every word occurs somewhere in name/subtitle', () => {
    expect(matchesQuery(recipe, 'Sauerteigbrot Kruste')).toBe(true)
  })

  it('matches on a word that only appears in an ingredient name', () => {
    expect(matchesQuery(recipe, 'Roggenmehl')).toBe(true)
  })

  it('matches ingredient names case-insensitively, combined with other words', () => {
    expect(matchesQuery(recipe, 'roggenmehl Kruste')).toBe(true)
  })

  it('does not match text that only appears in a step title/description', () => {
    expect(matchesQuery(recipe, 'Gusseisentopf')).toBe(false)
  })

  it('does not match text that only appears in an ingredient note', () => {
    expect(matchesQuery(recipe, 'handwarm')).toBe(false)
  })

  it('returns false when nothing matches', () => {
    expect(matchesQuery(recipe, 'zzzznotfound')).toBe(false)
  })

  it('excludes recipes containing a "!"-prefixed term', () => {
    expect(matchesQuery(recipe, '!Roggenmehl')).toBe(false)
  })

  it('matches recipes NOT containing a "!"-prefixed term', () => {
    expect(matchesQuery(recipe, '!zzzznotfound')).toBe(true)
  })

  it('exclusion is case-insensitive', () => {
    expect(matchesQuery(recipe, '!ROGGENMEHL')).toBe(false)
  })

  it('combines positive and negative terms (AND semantics)', () => {
    expect(matchesQuery(recipe, 'Kruste !zzzznotfound')).toBe(true)
    expect(matchesQuery(recipe, 'Kruste !Roggenmehl')).toBe(false)
    expect(matchesQuery(recipe, 'zzzznotfound !Roggenmehl')).toBe(false)
  })

  it('ignores a bare "!" while the user is still typing', () => {
    expect(matchesQuery(recipe, '!')).toBe(true)
    expect(matchesQuery(recipe, 'Kruste !')).toBe(true)
  })
})

describe('recipeTotalMinutes', () => {
  it('sums the default step durations', () => {
    expect(recipeTotalMinutes({ steps: [{ dur: 15 }, { dur: 90 }, { dur: 45 }] })).toBe(150)
  })

  it('ignores flexible min/max and uses the default duration', () => {
    expect(recipeTotalMinutes({ steps: [{ dur: 120, min: 60, max: 240 }] })).toBe(120)
  })

  it('returns 0 for a recipe without steps', () => {
    expect(recipeTotalMinutes({})).toBe(0)
  })

  it('matches computeSchedule totalMinutes for every recipe', () => {
    for (const r of RECIPES) {
      expect(recipeTotalMinutes(r)).toBe(computeSchedule(r, FINISH).totalMinutes)
    }
  })
})

describe('sortRecipes', () => {
  const a = { name: 'Ähre', steps: [{ dur: 300 }] }
  const b = { name: 'Baguette', steps: [{ dur: 60 }] }
  const c = { name: 'Ciabatta', steps: [{ dur: 60 }] }

  it('sorts alphabetically by default', () => {
    expect(sortRecipes([c, b, a]).map(r => r.name)).toEqual(['Ähre', 'Baguette', 'Ciabatta'])
  })

  it('sorts by total duration, shortest first', () => {
    expect(sortRecipes([a, b, c], 'duration').map(r => r.name)).toEqual(['Baguette', 'Ciabatta', 'Ähre'])
  })

  it('breaks duration ties alphabetically', () => {
    expect(sortRecipes([c, b], 'duration').map(r => r.name)).toEqual(['Baguette', 'Ciabatta'])
  })

  it('falls back to alphabetical for an unknown mode', () => {
    expect(sortRecipes([c, a, b], 'nonsense').map(r => r.name)).toEqual(['Ähre', 'Baguette', 'Ciabatta'])
  })

  it('does not mutate the input array', () => {
    const input = [c, b, a]
    sortRecipes(input, 'duration')
    expect(input.map(r => r.name)).toEqual(['Ciabatta', 'Baguette', 'Ähre'])
  })
})

describe('sort mode persistence', () => {
  const makeStore = (initial = {}) => ({
    data: { ...initial },
    getItem(k) { return k in this.data ? this.data[k] : null },
    setItem(k, v) { this.data[k] = v },
  })

  it('defaults to name when nothing is stored', () => {
    expect(loadSortMode(makeStore())).toBe('name')
  })

  it('reads back a persisted mode', () => {
    const store = makeStore()
    persistSortMode(store, 'duration')
    expect(store.data[SORT_KEY]).toBe('duration')
    expect(loadSortMode(store)).toBe('duration')
  })

  it('ignores an unknown stored value', () => {
    expect(loadSortMode(makeStore({ [SORT_KEY]: 'nonsense' }))).toBe('name')
  })

  it('never persists an unknown mode', () => {
    const store = makeStore()
    persistSortMode(store, 'nonsense')
    expect(store.data[SORT_KEY]).toBe('name')
  })

  it('survives a throwing store', () => {
    const bad = { getItem() { throw new Error('nope') }, setItem() { throw new Error('nope') } }
    expect(loadSortMode(bad)).toBe('name')
    expect(() => persistSortMode(bad, 'duration')).not.toThrow()
  })
})

describe('sync meta storage', () => {
  const makeStore = (initial = {}) => ({
    data: { ...initial },
    getItem(k) { return k in this.data ? this.data[k] : null },
    setItem(k, v) { this.data[k] = v },
    removeItem(k) { delete this.data[k] },
  })

  it('is null when no account is connected', () => {
    expect(readSyncMeta(makeStore())).toBeNull()
  })

  it('round-trips and clears', () => {
    const store = makeStore()
    const meta = { ...emptySyncMeta('a@b.de'), token: 't', dirty: true }
    writeSyncMeta(store, meta)
    expect(readSyncMeta(store)).toEqual(meta)
    clearSyncMeta(store)
    expect(store.data[SYNC_KEY]).toBeUndefined()
  })

  it('fills missing fields and rejects garbage', () => {
    expect(readSyncMeta(makeStore({ [SYNC_KEY]: '{"email":"a@b.de"}' }))).toEqual(emptySyncMeta('a@b.de'))
    expect(readSyncMeta(makeStore({ [SYNC_KEY]: '{oops' }))).toBeNull()
    expect(readSyncMeta(makeStore({ [SYNC_KEY]: '{"token":"t"}' }))).toBeNull()
    expect(readSyncMeta(makeStore({ [SYNC_KEY]: '[]' }))).toBeNull()
  })

  it('lives outside the schedoughler. namespace', () => {
    expect(SYNC_KEY.startsWith('schedoughler.')).toBe(false)
  })
})

describe('tokenValid', () => {
  const now = new Date('2026-10-04T10:00:00Z')
  const meta = expiresAt => ({ ...emptySyncMeta('a@b.de'), token: 't', tokenExpiresAt: expiresAt })

  it('needs a token with an expiry', () => {
    expect(tokenValid(emptySyncMeta('a@b.de'), now)).toBe(false)
  })

  it('renews a minute early', () => {
    expect(tokenValid(meta('2026-10-04T10:02:00Z'), now)).toBe(true)
    expect(tokenValid(meta('2026-10-04T10:00:30Z'), now)).toBe(false)
  })
})

describe('decideSync', () => {
  const meta = (baseVersion, dirty) => ({ ...emptySyncMeta('a@b.de'), baseVersion, dirty })
  const remote = version => ({ id: 'f', version })

  it('seeds a missing remote file', () => {
    expect(decideSync(meta(null, false), null)).toBe('upload')
    expect(decideSync(meta('3', false), null)).toBe('upload')
  })

  it('merges on the first connection to an existing file', () => {
    expect(decideSync(meta(null, true), remote('3'))).toBe('merge')
  })

  it('uploads local edits against an unchanged remote', () => {
    expect(decideSync(meta('3', false), remote('3'))).toBe('idle')
    expect(decideSync(meta('3', true), remote('3'))).toBe('upload')
  })

  it('downloads a changed remote, or flags a conflict', () => {
    expect(decideSync(meta('3', false), remote('5'))).toBe('download')
    expect(decideSync(meta('3', true), remote('5'))).toBe('conflict')
  })
})

describe('conflictWinner', () => {
  it('lets the newer side win, a tie going to remote', () => {
    expect(conflictWinner('2026-10-04T10:00:01Z', '2026-10-04T10:00:00Z')).toBe('local')
    expect(conflictWinner('2026-10-04T10:00:00Z', '2026-10-04T10:00:00Z')).toBe('remote')
    expect(conflictWinner('2026-10-04T09:00:00Z', '2026-10-04T10:00:00Z')).toBe('remote')
    expect(conflictWinner(null, '2026-10-04T10:00:00Z')).toBe('remote')
  })
})

describe('sync payload', () => {
  const state = {
    saved: { a: { target: 1_000, overrides: { 2: 30 } } },
    starred: { b: true },
  }

  it('carries only saved bakes and stars', () => {
    const payload = buildSyncPayload(state, new Date('2026-10-04T10:00:00Z'))
    expect(Object.keys(payload).sort()).toEqual(['app', 'exportedAt', 'format', 'saved', 'starred'])
    expect(parseSyncPayload(JSON.stringify(payload))).toEqual({ ok: true, payload })
  })

  it('refuses anything else', () => {
    const good = buildSyncPayload(state)
    expect(parseSyncPayload('{oops')).toEqual({ ok: false, reason: 'invalid-json' })
    for (const bad of [
      [],
      { ...good, app: 'til-valhall' },
      { ...good, format: 2 },
      { ...good, saved: [] },
      { ...good, starred: null },
      { ...good, exportedAt: undefined },
      { ...good, saved: { a: { target: 'soon' } } },
    ]) {
      expect(parseSyncPayload(JSON.stringify(bad)).ok).toBe(false)
    }
  })
})

describe('mergeSyncState', () => {
  const now = Date.parse('2026-10-04T10:00:00Z')
  const hour = 60 * 60 * 1000

  it('unites both sides, the later finish time winning per recipe', () => {
    const local = {
      saved: { a: { target: now + 2 * hour, overrides: { 1: 10 } }, b: { target: now + hour, overrides: {} } },
      starred: { x: true },
    }
    const remote = {
      saved: { a: { target: now + hour, overrides: {} }, c: { target: now + 3 * hour, overrides: { 0: 5 } } },
      starred: { y: true },
    }
    expect(mergeSyncState(local, remote, now)).toEqual({
      saved: {
        a: { target: now + 2 * hour, overrides: { 1: 10 } },
        b: { target: now + hour, overrides: {} },
        c: { target: now + 3 * hour, overrides: { 0: 5 } },
      },
      starred: { x: true, y: true },
    })
  })

  it('prunes expired bakes and leaves its inputs alone', () => {
    const local = { saved: { old: { target: now - 3 * hour, overrides: {} } }, starred: {} }
    const remote = { saved: {}, starred: {} }
    const merged = mergeSyncState(local, remote, now)
    expect(merged.saved).toEqual({})
    expect(local.saved.old).toBeDefined()
  })
})

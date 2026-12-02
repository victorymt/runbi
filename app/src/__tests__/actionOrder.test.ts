// ============================================================
// 提示词按钮排序的 store 契约：顺序持久化、增删改后保持稳定、恢复默认排序。
// 纯算法在 test-lib.mjs 里测；这里测「store 真的把顺序写进 settings 并且落盘」。
// ============================================================

import { clear, get, set } from 'idb-keyval'
import { beforeEach, describe, expect, it } from 'vitest'
import { createAction, DEFAULT_ACTIONS, normalizeActions } from '../lib/actions'
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../lib/storage'
import { useApp } from '../store'
import { seedState, sleep } from './helpers'

const state = () => useApp.getState()
const labels = () => state().settings.actions.map((a) => a.label)
const ids = () => state().settings.actions.map((a) => a.id)

describe('提示词按钮排序（store）', () => {
  beforeEach(async () => {
    // store 的 Settings 写入是串行队列 + 防抖的：上一个用例排队的任务可能在 clear() 之后才落地。
    // 先等它落地再清一次，否则读到的是上一个用例的顺序（本文件的用例都在改顺序，串味特别明显）。
    await sleep(80)
    await clear()
    seedState()
  })

  it('moveAction 改变顺序并写入 settings', () => {
    state().moveAction('continue', 0)
    expect(labels()[0]).toBe('续写')
    expect(labels()).toEqual(['续写', '润色', '改写', '扩写', '缩写'])
    // 其他动作的字段没有被动过
    expect(state().settings.actions[1]).toEqual(DEFAULT_ACTIONS[0])
  })

  it('moveAction 越界夹取，位置没变化时不写盘', () => {
    state().moveAction('polish', 99)
    expect(labels()[labels().length - 1]).toBe('润色')

    // 位置没变化时必须整个 settings 对象都不变：
    // 只看 settings.actions 抓不到 —— 因为 updateSettings({actions: list}) 传的还是同一个数组引用。
    const before = state().settings
    state().moveAction('polish', labels().length - 1)
    expect(state().settings).toBe(before)
    // 找不到的 id 同理
    state().moveAction('no-such-action', 0)
    expect(state().settings).toBe(before)
  })

  it('moveActionBy 单步移动，到边界时不动', () => {
    state().moveActionBy('rewrite', -1)
    expect(labels()).toEqual(['改写', '润色', '续写', '扩写', '缩写'])
    // 首位继续上移：整个 settings 都不变（说明没写盘）
    const before = state().settings
    state().moveActionBy('rewrite', -1)
    expect(state().settings).toBe(before)
  })

  it('排序结果会持久化：重新读回的顺序不变', async () => {
    state().moveAction('shorten', 0)
    state().moveAction('continue', 1)
    const expected = labels()
    // 等写队列落盘
    await sleep(60)
    const saved = await loadSettings()
    expect(saved.actions.map((a) => a.label)).toEqual(expected)
    // 模拟重进：从 IndexedDB 读回来的归一化结果顺序一致
    expect(normalizeActions(saved.actions).map((a) => a.label)).toEqual(expected)
  })

  it('新增动作追加到末尾，已有顺序保持不变', () => {
    state().moveAction('continue', 0)
    const before = labels()
    state().saveAction(createAction({ id: 'act-new', label: '客户版', instruction: '改成客户能看懂的说法' }))
    expect(labels().slice(0, before.length)).toEqual(before)
    expect(labels()[labels().length - 1]).toBe('客户版')
  })

  it('删除动作后剩余相对顺序不变', () => {
    state().moveAction('shorten', 0)
    state().moveAction('continue', 0)
    // 现在是 续写、缩写、润色、改写、扩写
    expect(labels()).toEqual(['续写', '缩写', '润色', '改写', '扩写'])
    state().deleteAction('polish')
    expect(labels()).toEqual(['续写', '缩写', '改写', '扩写'])
  })

  it('重命名（保存同一个 id）不改变它在列表里的位置', () => {
    state().moveAction('continue', 0)
    const before = ids()
    const rewrite = state().settings.actions.find((a) => a.id === 'rewrite')
    expect(rewrite).toBeTruthy()
    state().saveAction({ ...rewrite!, label: '换个说法', instruction: rewrite!.instruction })
    expect(ids()).toEqual(before)
    expect(labels()[2]).toBe('换个说法')
  })

  it('恢复默认排序：内置回内置顺序、自定义接在后面、提示词不变', () => {
    state().saveAction(createAction({ id: 'act-mine', label: '我的动作', instruction: '我的提示词' }))
    state().moveAction('act-mine', 0)
    state().moveAction('shorten', 1)
    // 改过的提示词必须活着
    state().saveAction({ ...DEFAULT_ACTIONS[0], instruction: '我自己改的润色提示词' })

    state().resetActionOrder()
    expect(labels()).toEqual(['润色', '改写', '续写', '扩写', '缩写', '我的动作'])
    expect(state().settings.actions[0].instruction).toBe('我自己改的润色提示词')
    expect(labels()).toContain('我的动作')
  })

  it('已经是默认顺序时点恢复默认排序只提示、不写盘', () => {
    const before = state().settings.actions
    state().resetActionOrder()
    expect(state().settings.actions).toBe(before)
    expect(state().toasts.some((t) => t.text.includes('已经是默认排序'))).toBe(true)
  })

  it('老数据（没有顺序字段）读回后按数组顺序，不报错', async () => {
    // 模拟旧版本保存的 actions：字段齐全但顺序是用户改过的
    const shuffled = [
      { ...DEFAULT_ACTIONS[4] },
      { ...DEFAULT_ACTIONS[0] },
      createAction({ id: 'act-old', label: '老自定义', instruction: '老提示词' }),
    ]
    // 先让队列里残留的写入落地，再覆盖成「旧数据」
    await sleep(80)
    await set('runbi:settings', { ...DEFAULT_SETTINGS, actions: shuffled })
    const loaded = await loadSettings()
    expect(loaded.actions.map((a) => a.label)).toEqual(['缩写', '润色', '老自定义'])
  })

  it('清洗不会打乱顺序（去重 / 补默认值时保持原有相对顺序）', () => {
    const messy = [
      { ...DEFAULT_ACTIONS[2] }, // 续写
      { ...DEFAULT_ACTIONS[2] }, // 重复 id：丢掉，但它不该把后面的顺序带乱
      { id: 'bad', label: '' }, // 坏数据：补默认标题但保留位置
      { ...DEFAULT_ACTIONS[0] }, // 润色
    ]
    const cleaned = normalizeActions(messy)
    expect(cleaned.map((a) => a.label)).toEqual(['续写', '未命名动作', '润色'])
  })

  it('手动落盘的顺序与内存一致（顺序就是唯一的真相，不额外存排序索引）', async () => {
    await sleep(80)
    state().moveAction('continue', 0)
    const inMemory = labels()
    await saveSettings(state().settings)
    const raw = await get<{ actions: { label: string }[] }>('runbi:settings')
    expect(raw?.actions.map((a) => a.label)).toEqual(inMemory)
    expect(inMemory[0]).toBe('续写')
  })
})

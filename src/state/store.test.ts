import { describe, expect, it, vi } from 'vitest'
import { createInitialState, createStore } from './store'

function baseState() {
  return createInitialState(null)
}

describe('createStore', () => {
  it('getState 返回初始状态', () => {
    const store = createStore(baseState())
    expect(store.getState().connection.status).toBe('idle')
    expect(store.getState().queue).toEqual([])
  })

  it('update 合并部分状态', () => {
    const store = createStore(baseState())
    store.update({ statusText: 'hello' })
    expect(store.getState().statusText).toBe('hello')
    expect(store.getState().connection.status).toBe('idle')
  })

  it('update 支持函数式读取旧状态', () => {
    const store = createStore(baseState())
    store.update((s) => ({
      connection: { ...s.connection, status: 'connecting' },
    }))
    expect(store.getState().connection.status).toBe('connecting')
  })

  it('订阅者在每次 update 后被通知，未触碰的切片保持同一引用', () => {
    const store = createStore(baseState())
    const listener = vi.fn()
    const unsub = store.subscribe(listener)

    const beforeQueue = store.getState().queue
    store.update({ statusText: 'x' })

    expect(listener).toHaveBeenCalled()
    expect(store.getState().queue).toBe(beforeQueue)
    expect(store.getState().statusText).toBe('x')

    unsub()
    store.update({ statusText: 'y' })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('createInitialState 标记手动输入 UI 的可见性', () => {
    const withLan = createInitialState('192.168.1.5')
    expect(withLan.ui.ipInputVisible).toBe(false)
    expect(withLan.ui.lanAddress).toBe('192.168.1.5')

    const withoutLan = createInitialState(null)
    expect(withoutLan.ui.ipInputVisible).toBe(true)
  })
})

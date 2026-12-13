// @vitest-environment jsdom
/** Exercises the canvas DOM independently of SVG layout support. */
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { Machine } from '../src/client/dsl/flow/nodes/environment/Machine.tsx'
import { Human } from '../src/client/dsl/flow/nodes/environment/Human.tsx'
import { Actor } from '../src/client/dsl/flow/nodes/interaction/Actor.tsx'
import { BaseObject } from '../src/client/dsl/flow/nodes/interaction/BaseObject.tsx'
import { CombinedFragment } from '../src/client/dsl/flow/nodes/interaction/CombinedFragment.tsx'
import { State } from '../src/client/dsl/flow/nodes/internalConstraints/State.tsx'
import { Condition } from '../src/client/dsl/flow/nodes/internalConstraints/Condition.tsx'
import { Start } from '../src/client/dsl/flow/nodes/internalConstraints/Start.tsx'
import { Call } from '../src/client/dsl/flow/nodes/internalConstraints/Call.tsx'
import { Page } from '../src/client/dsl/flow/nodes/dialogMap/Page.tsx'

afterEach(cleanup)

it('preserves BAIC labels, lifelines, fragment divisions, badges, actions and widgets', () => {
  const node = {
    getSize: () => ({ width: 120, height: 160 }),
    getData: () => ({
      nodeName: 'Main', className: 'Machine', dynamic: ['tick'], normal: ['reset'],
      conditions: ['first', 'second'], widgets: ['Cancel', 'OK'],
    }),
  }
  const shapes = [Machine, Human, Actor, BaseObject, CombinedFragment, State, Condition, Start, Call, Page]
  const { container } = render(createElement('div', {}, shapes.map(shape => createElement(shape, { node, key: shape.name }))))
  const content = (selector: string) => container.querySelector(selector)?.textContent
  expect(container.querySelectorAll('.node-wrapper__content')).toHaveLength(3)
  expect(content('.node-wrapper__content')).toBe('Main')
  expect(container.querySelectorAll('.seq-base-lifeline__line')).toHaveLength(2)
  expect(container.querySelector('.seq-actor svg circle')).toBeTruthy()
  expect(content('.seq-lifeline__label')).toBe('Main:Machine')
  expect(content('.seq-fragment__divider-label')).toBe('[second]')
  expect(content('.state-node__badge-text')).toBe('S')
  expect(content('.state-node__row--during')).toBe('tick')
  expect(content('.state-node__content')).toContain('reset')
  expect(content('.condition-node')).toContain('YesNo')
  expect(container.querySelector('.start-node__shape')).toBeTruthy()
  expect(content('.node-wrapper__badge-text')).toBe('fx')
  expect(content('.dialog-page-node__badge-text')).toBe('P')
  expect(content('.dialog-page-node__detail')).toBe('CancelOK')
  expect(container.querySelector('input, textarea, button')).toBeNull()
})

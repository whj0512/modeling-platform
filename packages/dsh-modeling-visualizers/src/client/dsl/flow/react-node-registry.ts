/** Plugin-owned X6 shape registrations shared by all live canvases. */
import { Graph as X6 } from '@antv/x6'
import { register, shapeMaps } from '@antv/x6-react-shape'
import { Machine } from './nodes/environment/Machine.tsx'
import { Human } from './nodes/environment/Human.tsx'
import { Controller } from './nodes/environment/Controller.tsx'
import { Device } from './nodes/environment/Device.tsx'
import { ControlUnit } from './nodes/environment/ControlUnit.tsx'
import { FunctionalModule } from './nodes/environment/FunctionalModule.tsx'
import { Start } from './nodes/internalConstraints/Start.tsx'
import { Then } from './nodes/internalConstraints/Then.tsx'
import { Condition } from './nodes/internalConstraints/Condition.tsx'
import { State } from './nodes/internalConstraints/State.tsx'
import { Call } from './nodes/internalConstraints/Call.tsx'
import { Comment } from './nodes/internalConstraints/Comment.tsx'
import { Goto } from './nodes/internalConstraints/Goto.tsx'
import { Graph } from './nodes/internalConstraints/Graph.tsx'
import { TruthTable } from './nodes/internalConstraints/TruthTable.tsx'
import { Actor } from './nodes/interaction/Actor.tsx'
import { BaseObject } from './nodes/interaction/BaseObject.tsx'
import { CombinedFragment } from './nodes/interaction/CombinedFragment.tsx'
import { Page } from './nodes/dialogMap/Page.tsx'

const shapes = {
  'machine-node': Machine,
  'human-node': Human,
  'controller-node': Controller,
  'device-node': Device,
  'control-unit-node': ControlUnit,
  'functional-module-node': FunctionalModule,
  'start-node': Start,
  'then-node': Then,
  'condition-node': Condition,
  'state-node': State,
  'call-node': Call,
  'comment-node': Comment,
  'goto-node': Goto,
  'graph-node': Graph,
  'truth-node': TruthTable,
  'seq-actor-node': Actor,
  'seq-object-node': BaseObject,
  'seq-fragment-node': CombinedFragment,
  'page-node': Page,
}

/**
 * Installs the canvas-only visual components in the private X6 bundle.
 * @returns disposer for both the React view map and the X6 registry.
 */
export function registerNodes() {
  for (const [shape, component] of Object.entries(shapes)) {
    register({ shape, component, effect: ['data', 'size'] })
  }
  return () => {
    for (const shape of Object.keys(shapes)) {
      X6.unregisterNode(shape)
      Reflect.deleteProperty(shapeMaps, shape)
    }
  }
}

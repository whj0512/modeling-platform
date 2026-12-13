/** BAIC declaration, property and control vocabularies adapted to CodeMirror streams. */
import { autocompletion, snippetCompletion } from '@codemirror/autocomplete'
import { StreamLanguage, bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import type { DslDimension } from '@modeling/dsh-modeling-protocol'

const palette = HighlightStyle.define([
  { tag: tags.keyword, color: 'light-dark(#7137a1, #dca4ff)', fontWeight: '600' },
  { tag: tags.propertyName, color: 'light-dark(#096486, #70d9fa)' },
  { tag: tags.string, color: 'light-dark(#136744, #97dfb2)' },
  { tag: tags.number, color: 'light-dark(#9d4b0a, #ffb575)' },
  { tag: tags.comment, color: 'light-dark(#657287, #a6b3ca)', fontStyle: 'italic' },
])

const words = {
  IBD: 'Environment Machine Human Device Controller ControlUnit FunctionalModule Connect Interaction Signal Event from to',
  ESD: 'Scenario Interaction if elif else while and or not in true false',
  SC: 'Statechart State Condition Call Start Transition loop condition from to entry_actions during_actions exit_actions yes no params in out script enable_inverse inverse_script pre_think post_think express type label value true false',
  UI: 'DialogMap Entry Page Transition widgets widget_id type name action action_type target condition display_variants variant_id display_text trigger trigger_type from to data_carried null',
}

const snippets = {
  IBD: [
    'Environment {\n\tHuman #{User};\n\tMachine #{System};\n}',
    'Connect from #{User} to #{System} {\n\tInteraction #{Name} { Event #{EventName} };\n};',
    'Interaction #{Name} { Signal #{SignalName} };',
  ],
  ESD: [
    'Scenario #{Name} {\n\tInteraction #{Message};\n}', 'if (#{condition}) {\n\t#{}\n} else {\n\t#{}\n}',
    'while (#{condition}) {\n\t#{}\n}', 'Interaction #{Message};',
  ],
  SC: [
    'Statechart #{Name} {\n\tStart #{Initial};\n}', 'State #{Name} {\n\tduring_actions: []\n};',
    'Transition #{Name} { from: #{Source} to: #{Target} };', 'Condition #{Name} { condition: "#{expression}" yes: #{Transition} };',
  ],
  UI: [
    'DialogMap #{Name} {\n\tEntry #{Initial};\n}', 'Page #{Name} {\n\twidgets: []\n};',
    'Transition #{Name} { trigger:"#{event}" trigger_type:"auto" from:#{Source} to:#{Target} };',
  ],
}

/**
 * Creates lexical highlighting and keyword/snippet completion without a grammar checker.
 * @param dimension - active DSL family.
 * @returns CodeMirror language extensions.
 */
export function dslLanguage(dimension: DslDimension) {
  const keywords = new Set(words[dimension].split(' '))
  const options = [
    ...snippets[dimension].map(template => snippetCompletion(template, { label: template.slice(0, template.indexOf(' ')) + ' …', type: 'snippet' })),
    ...Array.from(keywords, label => ({ label, type: 'keyword' })),
  ]
  return [
    StreamLanguage.define({
      startState: () => ({ block: false }),
      token(stream, state) {
        if (state.block || stream.match('/*')) {
          state.block = !stream.match(/^.*?\*\//)
          if (state.block) stream.skipToEnd()
          return 'comment'
        }
        if (stream.eatSpace()) return null
        if (stream.match(/\/\/.*/)) return 'comment'
        if (stream.match(/"(?:[^"\\]|\\.)*"?/)) return 'string'
        if (stream.match(/-?\d+(?:\.\d+)?/)) return 'number'
        if (stream.match(/[\p{L}_][\p{L}\d_-]*/u)) {
          const word = stream.current()
          return keywords.has(word) ? /^[A-Z]|^(if|elif|else|while)$/.test(word) ? 'keyword' : 'propertyName' : 'variableName'
        }
        stream.next()
        return null
      },
    }),
    bracketMatching(), syntaxHighlighting(palette),
    autocompletion({ override: [(context) => {
      const match = context.matchBefore(/[\p{L}\d_-]*/u)
      return !match || (!match.text && !context.explicit) ? null : { from: match.from, options }
    }] }),
  ]
}

/** CodeMirror lifetime, selection tracking, line diagnostics and requirement navigation. */
import { useLayoutEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, drawSelection, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { completionKeymap } from '@codemirror/autocomplete'
import { lintGutter, setDiagnostics } from '@codemirror/lint'
import type { DslDimension } from '@modeling/dsh-modeling-protocol'
import { dslLanguage } from './dsl-languages.ts'

interface CodeMirrorDslEditorProps {
  readonly text: string
  readonly dimension: DslDimension
  readonly readOnly: boolean
  readonly save: () => void
  readonly edit: (text: string) => void
  readonly select: (text: string) => void
  readonly diagnostic: { readonly line: number; readonly message: string } | null
  readonly anchor: string
  readonly requirement: string
  readonly visible: boolean
}

const theme = EditorView.theme({
  '&': { height: '100%', color: 'inherit', background: 'transparent', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'Consolas, monospace', lineHeight: '1.7', overflow: 'auto' },
  '.cm-content': { caretColor: 'currentColor', padding: '10px 0' },
  '.cm-gutters': { color: 'var(--text-secondary, GrayText)', background: 'transparent', border: 'none', paddingLeft: '4px' },
  '.cm-activeLine': { background: 'color-mix(in srgb, currentColor 5%, transparent)' },
  '.cm-diagnostic-error': { borderColor: '#dc4545' },
  '.cm-lintRange-error': { backgroundColor: '#f044441c' },
  '.cm-tooltip': { background: 'var(--bg-card, Canvas)', color: 'inherit' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: '#4e9eff55' },
})

function locate(view: EditorView, anchor: string, requirement: string) {
  const doc = view.state.doc
  if (!anchor && !requirement) return
  const target = anchor.split('#').at(-1)?.trim()
  let fallback = 0
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number).text
    const declaration = /^\s*[A-Z]\w*\s+([^\s;{]+)/.exec(line)
    if (target && (declaration?.[1] === target || line.trim() === '#' + target)) {
      fallback = number
      break
    }
    if (!fallback && requirement && /\/\/\s*(?:req|requirement_ids)\s*:/i.test(line)
      && line.split(/\/\/\s*(?:req|requirement_ids)\s*:/i)[1]?.split(/[\s,，;]+/).includes(requirement)) fallback = number
  }
  if (fallback) {
    const { from, to } = doc.line(fallback)
    view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
  }
}

/**
 * Keeps undo history across view changes and scopes CodeMirror style modules to the editor.
 * @param props - initial text and current actions.
 * @returns an isolated editor host.
 */
export function CodeMirrorDslEditor(props: CodeMirrorDslEditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const actions = useRef(props)
  const { dimension, readOnly, diagnostic, anchor, requirement, visible } = props
  useLayoutEffect(() => { actions.current = props })
  useLayoutEffect(() => {
    if (!host.current) return
    const root = host.current.shadowRoot ?? host.current.attachShadow({ mode: 'open' })
    const view = new EditorView({
      parent: root, root, doc: actions.current.text,
      extensions: [
        theme, drawSelection(), lineNumbers(), history(), highlightActiveLine(), lintGutter(),
        EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ spellcheck: 'false', tabindex: '0', 'aria-readonly': String(readOnly) }),
        keymap.of([
          { key: 'Mod-s', run: () => { if (!readOnly) actions.current.save(); return true } },
          ...completionKeymap, ...defaultKeymap, ...historyKeymap,
        ]),
        dslLanguage(dimension),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) actions.current.edit(update.state.doc.toString())
          if (update.docChanged || update.selectionSet) {
            const { from, to } = update.state.selection.main
            actions.current.select(update.state.sliceDoc(from, to))
          }
        }),
      ],
    })
    editor.current = view
    return () => {
      editor.current = null
      view.destroy()
    }
  }, [dimension, readOnly])
  useLayoutEffect(() => {
    const view = editor.current
    if (view) locate(view, anchor, requirement)
  }, [anchor, requirement, dimension, readOnly])
  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const line = diagnostic && view.state.doc.line(Math.min(view.state.doc.lines, Math.max(1, diagnostic.line)))
    view.dispatch(setDiagnostics(view.state, line
      ? [{ from: line.from, to: line.to, severity: 'error', message: diagnostic.message }] : []))
  }, [diagnostic, dimension, readOnly])
  useLayoutEffect(() => { if (visible) editor.current?.requestMeasure() }, [visible])
  return <div className="modeling-dsl-code" hidden={!visible} ref={host} />
}

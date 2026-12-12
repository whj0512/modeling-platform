/** Collects a new SemVer release and editable copy for the derived manual command. */
import { workflowSemverSchema, workflowTemplateOptionsSchema } from '@modeling/dsh-modeling-protocol'
import type { PromptTemplateSpec, WorkflowReleaseRequest } from '@modeling/dsh-modeling-protocol'
import { useState } from 'react'

import { LockIcon } from '../skills/SkillIcons.tsx'
import type { Locale } from '../workflow-copy.ts'

interface PublishTemplateWizardProps {
  readonly definition: WorkflowReleaseRequest['definition']
  readonly preview: PromptTemplateSpec
  readonly busy: boolean
  readonly t: Locale
  readonly onCancel: () => void
  readonly onPublish: (request: WorkflowReleaseRequest) => void
}

/** @param props - validated graph and Host-derived preview. @returns release setup and confirmation. */
export function PublishTemplateWizard({ definition, preview, busy, t, onCancel, onPublish }: PublishTemplateWizardProps) {
  const [version, setVersion] = useState('')
  const [releaseNotes, setReleaseNotes] = useState('')
  const [slash, setSlash] = useState(preview.slashName)
  const [label, setLabel] = useState(preview.label)
  const [aliases, setAliases] = useState(preview.aliases.join('\n'))
  const [constraints, setConstraints] = useState(preview.immutableGuardrails.join('\n'))
  const [slots, setSlots] = useState(Object.fromEntries(preview.userSlots.map(slot => [slot.key, {
    label: slot.label, placeholder: slot.placeholder ?? '',
  }])))
  const parsed = workflowSemverSchema.safeParse(version)
  const template = workflowTemplateOptionsSchema.safeParse({
    slashName: slash, label: label.trim(), aliases: aliases.split('\n').map(value => value.trim()).filter(Boolean),
    immutableGuardrails: constraints.split('\n').map(value => value.trim()).filter(Boolean), slotCopy: slots,
  })
  return <div className="modeling-studio-modal">
    <form aria-label={t('studioPublishing')} role="dialog" aria-modal="true" onSubmit={(event) => {
      event.preventDefault()
      if (parsed.success && template.success) onPublish({ definition, version: parsed.data, releaseNotes, template: template.data })
    }}>
      <header className="modeling-studio-modal-head">
        <h2>{t('studioPublishing')}</h2>
      </header>
      <div className="modeling-studio-modal-body">
        <label>{t('studioVersion')}<input className="modeling-studio-mono-input" required placeholder="1.1.0" value={version}
          onChange={(event) => { setVersion(event.target.value) }} aria-invalid={version !== '' && !parsed.success} /></label>
        <label>{t('studioReleaseNotes')}<textarea value={releaseNotes} onChange={(event) => { setReleaseNotes(event.target.value) }} /></label>
        <label>{t('studioSlash')}<input className="modeling-studio-mono-input" required value={slash}
          onChange={(event) => { setSlash(event.target.value) }} /></label>
        <label>{t('studioLabel')}<input required value={label} onChange={(event) => { setLabel(event.target.value) }} /></label>
        <label>{t('studioAliases')}<textarea value={aliases} onChange={(event) => { setAliases(event.target.value) }} /></label>
        <label>{t('studioGuardrails')}<textarea value={constraints} onChange={(event) => { setConstraints(event.target.value) }} /></label>
        {preview.userSlots.length > 0 && <fieldset><legend>{t('studioSlots')}</legend>{preview.userSlots.map(slot =>
          <div key={slot.key} className="modeling-studio-slot-copy">
            <label>{slot.key} · {t('studioLabel')}<input value={slots[slot.key]?.label ?? ''} onChange={(event) => {
              const value = event.target.value
              setSlots(current => ({ ...current, [slot.key]: { label: value, placeholder: current[slot.key]?.placeholder ?? '' } }))
            }} /></label>
            <label>{t('studioSlotHint')}<input value={slots[slot.key]?.placeholder ?? ''} onChange={(event) => {
              const value = event.target.value
              setSlots(current => ({ ...current, [slot.key]: { label: current[slot.key]?.label ?? slot.label, placeholder: value } }))
            }} /></label>
          </div>)}</fieldset>}
        {preview.requiresExplicitAuth !== undefined && <p className="modeling-studio-auth-notice">
          <LockIcon size={14} />
          <span>{t('studioAuthorize')} · {preview.requiresExplicitAuth.operations.join(', ')}</span>
        </p>}
      </div>
      <div className="modeling-studio-modal-footer">
        <button type="button" disabled={busy} onClick={onCancel}>{t('studioCancel')}</button>
        <button type="submit" className="modeling-studio-primary" disabled={busy || !parsed.success || !template.success}>{t('studioPublishing')}</button>
      </div>
    </form>
  </div>
}

/** Presents declared inputs, outputs and parameters without editing the contract. */
import type { ReactNode } from 'react'
import type { SkillIoContract } from '@modeling/dsh-modeling-protocol'

import { InputArrowIcon, OutputArrowIcon, SlidersIcon } from './SkillIcons.tsx'
import type { SkillTranslator } from './skill-ui.ts'

/** A Skill contract and the panel translator. */
export interface SkillContractCardProps {
  readonly contract: SkillIoContract
  readonly t: SkillTranslator
}

/**
 * Displays the artifact flow and declared parameters.
 * @param props - the versionless contract.
 * @returns read-only contract cards.
 */
export function SkillContractCard({ contract, t }: SkillContractCardProps): ReactNode {
  return (
    <section aria-label={t('contract')} className="modeling-contract-section">
      <h3>{t('contract')}</h3>
      <dl className="modeling-contract">
        {(['inputs', 'outputs'] as const).map(key => (
          <div key={key} className="modeling-contract-card" data-kind={key}>
            <dt>
              {key === 'inputs' ? <InputArrowIcon size={14} /> : <OutputArrowIcon size={14} />}
              <span>{t(key)}</span>
            </dt>
            <dd>{contract[key].length === 0 ? <span className="modeling-contract-empty">{t('none')}</span> : (
              <ul className="modeling-chip-list">
                {[...new Set(contract[key])].map(value => (
                  <li key={value}><code className="modeling-artifact-chip">{value}</code></li>
                ))}
              </ul>
            )}</dd>
          </div>
        ))}
        <div className="modeling-contract-card" data-kind="params">
          <dt>
            <SlidersIcon size={14} />
            <span>{t('params')}</span>
          </dt>
          <dd>{Object.keys(contract.params).length === 0 ? <span className="modeling-contract-empty">{t('none')}</span> : (
            <ul className="modeling-chip-list">{Object.entries(contract.params).map(([key, value]) => (
              <li key={key}><code className="modeling-artifact-chip">{key} · {JSON.stringify(value)}</code></li>
            ))}</ul>
          )}</dd>
        </div>
      </dl>
    </section>
  )
}

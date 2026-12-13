/** Display-only data passed to BAIC React shapes by the four importers. */

/** Read-only subset of the BAIC node metadata. */
export interface DisplayData {
  readonly nodeName: string
  readonly comment?: string
  readonly dynamic?: readonly string[]
  readonly normal?: readonly string[]
  readonly widgets?: readonly string[]
  readonly conditions?: readonly string[]
  readonly dividers?: readonly number[]
  readonly className?: string
}

/** All canvas shapes are owned and sized by X6. */
export interface ShapeProps {
  readonly node: {
    readonly getSize: () => { readonly width: number; readonly height: number }
    readonly getData: () => DisplayData
  }
}

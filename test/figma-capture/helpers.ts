import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'

let nextId = 1

export function resetRawId(): void {
  nextId = 1
}

const defaultStyle = (): Record<string, string> => ({
  'display': 'block',
  'position': 'static',
  'visibility': 'visible',
  'opacity': '1',
  'overflow': 'visible',
  'background-color': 'rgba(0, 0, 0, 0)',
  'background-image': 'none',
  'box-shadow': 'none',
  'border-top-width': '0px',
  'border-right-width': '0px',
  'border-bottom-width': '0px',
  'border-left-width': '0px',
  'padding-top': '0px',
  'padding-right': '0px',
  'padding-bottom': '0px',
  'padding-left': '0px',
})

/** 測試用 RawNode 工廠；style 會與預設值合併。 */
export function raw(partial: Partial<RawNode> = {}): RawNode {
  return {
    id: nextId++,
    tag: 'div',
    classList: [],
    path: '',
    rect: { x: 0, y: 0, width: 0, height: 0 },
    children: [],
    ...partial,
    style: { ...defaultStyle(), ...(partial.style ?? {}) },
  }
}

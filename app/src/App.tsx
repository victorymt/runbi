import { useEffect } from 'react'
import { useApp } from './store'
import { DocList } from './components/DocList'
import { Editor } from './components/Editor'
import { ActionSheet } from './components/ActionSheet'
import { ContextSheet } from './components/ContextSheet'
import { SettingsSheet } from './components/SettingsSheet'
import { ActionEditorSheet } from './components/ActionEditorSheet'
import { ImportSheet } from './components/ImportSheet'
import { OutlineSheet } from './components/OutlineSheet'
import { BackupSheet } from './components/BackupSheet'
import { VersionsSheet } from './components/VersionsSheet'
import { ToastStack } from './components/ToastStack'

export default function App() {
  const ready = useApp((s) => s.ready)
  const doc = useApp((s) => s.doc)
  // 标签可以留在后台，所以「显示列表」和「有没有打开的文档」是两件事
  const listOpen = useApp((s) => s.listOpen)
  const hydrate = useApp((s) => s.hydrate)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  if (!ready) {
    return <div className="app" />
  }

  return (
    <>
      {listOpen || !doc ? <DocList /> : <Editor />}
      <ActionSheet />
      <ContextSheet />
      <SettingsSheet />
      <ActionEditorSheet />
      <ImportSheet />
      <OutlineSheet />
      <BackupSheet />
      <VersionsSheet />
      <ToastStack />
    </>
  )
}

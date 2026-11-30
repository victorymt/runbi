import { useEffect } from 'react'
import { useApp } from './store'
import { DocList } from './components/DocList'
import { Editor } from './components/Editor'
import { ActionSheet } from './components/ActionSheet'
import { ContextSheet } from './components/ContextSheet'
import { SettingsSheet } from './components/SettingsSheet'
import { ActionEditorSheet } from './components/ActionEditorSheet'
import { ImportSheet } from './components/ImportSheet'
import { ToastStack } from './components/ToastStack'

export default function App() {
  const ready = useApp((s) => s.ready)
  const doc = useApp((s) => s.doc)
  const hydrate = useApp((s) => s.hydrate)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  if (!ready) {
    return <div className="app" />
  }

  return (
    <>
      {doc ? <Editor /> : <DocList />}
      <ActionSheet />
      <ContextSheet />
      <SettingsSheet />
      <ActionEditorSheet />
      <ImportSheet />
      <ToastStack />
    </>
  )
}

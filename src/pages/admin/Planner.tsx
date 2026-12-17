import { useMemo, useState } from 'react'
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, closestCorners, useDroppable, useSensor, useSensors,
  type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Page } from '../../components'
import { saveWeekLayout, useCustomers, type WithId } from '../../lib/data'
import { shortAddress, WEEKDAYS } from '../../lib/format'
import type { Customer } from '../../lib/types'
import { useLastCompleted } from '../../lib/jobs'
import { dateThisWeek, isDue } from '../../lib/schedule'
import { todayLocal } from '../../lib/dates'

type Columns = Record<string, string[]>
const COLS = ['unassigned', ...WEEKDAYS.map((w) => w.value)]
const colLabel = (c: string) => (c === 'unassigned' ? 'No day yet' : WEEKDAYS.find((w) => w.value === c)!.label)

function layoutFrom(customers: WithId<Customer>[], crew: string): Columns {
  const cols: Columns = Object.fromEntries(COLS.map((c) => [c, []]))
  customers
    .filter((c) => c.active && c.schedule !== 'one-time' && (c.crew ?? 'crew1') === crew)
    .sort((a, b) => (a.routeOrder ?? 999) - (b.routeOrder ?? 999) || a.name.localeCompare(b.name))
    .forEach((c) => cols[c.day && cols[c.day] ? c.day : 'unassigned'].push(c.id))
  return cols
}

export default function Planner() {
  const { items, error } = useCustomers()
  const last = useLastCompleted()
  const [crew, setCrew] = useState('crew1')
  // Unsaved rearrangement; null means "show the saved layout live".
  const [draft, setDraft] = useState<Columns | null>(null)
  const dirty = draft !== null
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)

  const byId = useMemo(() => new Map((items ?? []).map((c) => [c.id, c])), [items])

  const cols = useMemo(() => draft ?? (items ? layoutFrom(items, crew) : null), [draft, items, crew])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const findCol = (id: string) => (cols && id in cols ? id : COLS.find((c) => cols?.[c].includes(id)))

  function onDragOver({ active, over }: DragOverEvent) {
    if (!cols || !over) return
    const from = findCol(String(active.id)), to = findCol(String(over.id))
    if (!from || !to || from === to) return
    {
      const prev = cols
      const fromItems = prev[from].filter((x) => x !== active.id)
      const toItems = [...prev[to]]
      const overIndex = toItems.indexOf(String(over.id))
      toItems.splice(overIndex >= 0 ? overIndex : toItems.length, 0, String(active.id))
      setDraft({ ...prev, [from]: fromItems, [to]: toItems })
    }
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    setActiveId(null)
    if (!cols || !over) return
    const col = findCol(String(active.id)), overCol = findCol(String(over.id))
    if (!col || col !== overCol) return
    const oldI = cols[col].indexOf(String(active.id)), newI = cols[col].indexOf(String(over.id))
    if (newI >= 0 && oldI !== newI) {
      setDraft({ ...cols, [col]: arrayMove(cols[col], oldI, newI) })
    }
  }

  async function save() {
    if (!cols) return
    setSaving(true)
    setSaveError('')
    try {
      await saveWeekLayout(cols)
      setDraft(null)
    } catch (e) {
      setSaveError((e as Error).message)
    }
    setSaving(false)
  }

  const active = activeId ? byId.get(activeId) : undefined

  return (
    <Page wide>
      <div className="page-head">
        <div>
          <h1>Weekly schedule</h1>
          <p className="muted">Drag customers onto a day and into stop order. Bi-weekly customers come up every other week, counted from their last completed cut, so a skipped visit comes back the next week.</p>
        </div>
        <div className="toolbar">
          <select className="input" value={crew} disabled={dirty} onChange={(e) => setCrew(e.target.value)}>
            {['crew1', 'crew2', 'crew3'].map((c) => <option key={c} value={c}>{c.replace('crew', 'Crew ')}</option>)}
          </select>
          {dirty && <button className="btn btn-ghost-neutral" onClick={() => setDraft(null)} disabled={saving}>Undo</button>}
          <button className="btn btn-primary" onClick={save} disabled={!dirty || saving}>{saving ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}</button>
        </div>
      </div>
      {(error || saveError) && <p className="error">{error || saveError}</p>}
      {!cols ? <p className="muted">Loading…</p> : (
        <DndContext sensors={sensors} collisionDetection={closestCorners}
          onDragStart={({ active }: DragStartEvent) => setActiveId(String(active.id))}
          onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
          <div className="planner">
            {COLS.map((c) => (
              <Column key={c} id={c} label={colLabel(c)} ids={cols[c]} byId={byId} last={last} />
            ))}
          </div>
          <DragOverlay>{active ? <Card c={active} overlay /> : null}</DragOverlay>
        </DndContext>
      )}
    </Page>
  )
}

function Column({ id, label, ids, byId, last }: { id: string; label: string; ids: string[]; byId: Map<string, WithId<Customer>>; last: Map<string, string> | null }) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <section className={`planner-col ${id === 'unassigned' ? 'planner-pool' : ''} ${isOver ? 'is-over' : ''}`}>
      <header className="planner-col-head">
        <strong>{label}</strong>
        <span className="muted">{ids.length}</span>
      </header>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div ref={setNodeRef} className="planner-drop">
          {ids.map((cid, i) => {
            const c = byId.get(cid)
            return c ? <SortableCard key={cid} c={c} n={id === 'unassigned' ? undefined : i + 1} dueThisWeek={biweeklyDue(c, id, last)} /> : null
          })}
          {ids.length === 0 && <p className="planner-empty">Drop customers here</p>}
        </div>
      </SortableContext>
    </section>
  )
}

/** For bi-weekly customers on a day: true if due this week, false if it's their off week. */
function biweeklyDue(c: WithId<Customer>, day: string, last: Map<string, string> | null): boolean | undefined {
  if (c.schedule !== 'biweekly' || day === 'unassigned' || !last) return undefined
  return isDue({ ...c, day: day as Customer['day'] }, dateThisWeek(day as NonNullable<Customer['day']>, todayLocal()), last.get(c.id))
}

function SortableCard({ c, n, dueThisWeek }: { c: WithId<Customer>; n?: number; dueThisWeek?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: c.id })
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.35 : 1 }} {...attributes} {...listeners}>
      <Card c={c} n={n} dueThisWeek={dueThisWeek} />
    </div>
  )
}

function Card({ c, n, overlay, dueThisWeek }: { c: WithId<Customer>; n?: number; overlay?: boolean; dueThisWeek?: boolean }) {
  return (
    <div className={`pcard ${overlay ? 'pcard-overlay' : ''}`}>
      {n && <span className="pcard-n">{n}</span>}
      <div className="pcard-body">
        <strong>{shortAddress(c.address)}</strong>
        <span className="muted">{c.name}</span>
      </div>
      <div className="pcard-tags">
        {c.schedule === 'biweekly' && (
          <span className={`tag ${dueThisWeek === false ? 'tag-muted' : ''}`} title="Bi-weekly">
            {dueThisWeek === undefined ? 'Bi-wk' : dueThisWeek ? 'Bi-wk · this week' : 'Bi-wk · off week'}
          </span>
        )}
        {c.type === 'commercial' && <span className="tag tag-alt">Com</span>}
      </div>
    </div>
  )
}

import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, fmtDate, fmtDateTime, label, today, useLoad } from '../lib';
import { useSession } from '../session';
import { ProblemScreen } from './auth';
import { Area, Badge, Button, Check, Empty, Field, Form, Load, Modal, Page, Select, Tabs, Text, useConfirm, useToast } from '../ui';

export function Notifications({ onRead }: { onRead: () => void }) {
  const n = useLoad('/notifications'), nav = useNavigate();
  const read = async (ids?: string[]) => { await api.post('/notifications/read', { ids }); onRead(); await n.reload(); };
  return <Page title="Notifications" actions={!!n.data?.unread && <Button onClick={() => read()}>Mark all as read</Button>}><Load from={n}>{(d: any) => (d.items.length ? <ul className="panel divide-y">{d.items.map((x: any) => <li key={x.id}><button className="flex w-full gap-3 px-4 py-3 text-left hover:bg-sunken/50" onClick={async () => { if (!x.readAt) await read([x.id]); if (x.link) nav(x.link); }}><span className={`mt-2 size-2 shrink-0 rounded-full ${x.readAt ? '' : 'bg-accent'}`} aria-label={x.readAt ? 'Read' : 'Unread'} /><span className="min-w-0 grow"><span className={x.readAt ? '' : 'font-semibold'}>{x.title}</span><span className="block text-muted">{x.body}</span></span><time className="shrink-0 text-sm text-muted">{fmtDateTime(x.createdAt)}</time></button></li>)}</ul> : <div className="panel"><Empty title="No notifications" /></div>)}</Load></Page>;
}

export function Announcements() {
  const { can, session } = useSession(), publish = can('announcements.publish'), [tab, setTab] = useState<'read' | 'manage'>('read'), l = useLoad<any[]>(`/announcements${tab === 'manage' ? '?manage=1' : ''}`), [open, setOpen] = useState(false), confirm = useConfirm(), toast = useToast();
  return <Page title="Announcements" actions={publish && <Button variant="primary" onClick={() => setOpen(true)}>New announcement</Button>}>
    {publish && <Tabs value={tab} onChange={setTab} items={[['read', 'For me'], ['manage', session!.user.role === 'SUPER_ADMIN' ? 'All published' : 'Published by me']]} />}
    <Load from={l}>{(rows) => (rows.length ? <div className="grid max-w-3xl gap-3">{rows.map((a) => <article key={a.id} className="panel p-5"><div className="flex flex-wrap items-start justify-between gap-2"><h2 className="text-lg">{a.title}</h2>{a.maintenance && <Badge tone="warn">System maintenance</Badge>}</div><p className="mb-3 text-sm text-muted">{a.createdByName}, {fmtDateTime(a.createdAt)}</p><p className="whitespace-pre-wrap">{a.body}</p>
      {tab === 'manage' && <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm text-muted"><span>For {a.audience === 'ALL' ? 'everyone' : a.audience === 'ROLE' ? label(a.roleKey) : `${a.departmentIds.length} department(s)`}{a.expiresAt && `, until ${fmtDate(a.expiresAt)}`}</span>{a.withdrawnAt ? <Badge tone="off">Withdrawn</Badge> : <Button small onClick={() => confirm({ title: 'Withdraw announcement?', body: `"${a.title}" will no longer be shown.`, action: 'Withdraw', run: async () => { await api.post(`/announcements/${a.id}/withdraw`); await l.reload(); } })}>Withdraw</Button>}</div>}</article>)}</div> : <div className="panel"><Empty title="No announcements" /></div>)}</Load>
    {open && <Modal title="New announcement" onClose={() => setOpen(false)}><AnnounceForm onCancel={() => setOpen(false)} onDone={() => { setOpen(false); toast.ok('Announcement published.'); void l.reload(); }} /></Modal>}</Page>;
}
function AnnounceForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const deps = useLoad<any[]>('/org/departments'), [f, set] = useState({ title: '', body: '', maintenance: false, audience: 'ALL', roleKey: 'EMPLOYEE', departmentIds: [] as string[], expiresOn: '' }), u = (k: string) => (v: any) => set((p) => ({ ...p, [k]: v }));
  return <Form submit="Publish" onCancel={onCancel} onSubmit={async () => { await api.post('/announcements', { ...f, roleKey: f.audience === 'ROLE' ? f.roleKey : null, expiresOn: f.expiresOn || null }); onDone(); }}>
    <Text label="Title" name="title" value={f.title} onChange={u('title')} maxLength={140} /><Area label="Announcement" name="body" rows={6} maxLength={5000} value={f.body} onChange={u('body')} />
    <div className="grid gap-4 sm:grid-cols-2"><Select label="Who should see it?" name="audience" value={f.audience} onChange={u('audience')} options={[['ALL', 'Everyone'], ['ROLE', 'One access level'], ['DEPARTMENT', 'Chosen departments']]} /><Text label="Last day to show (optional)" name="expiresOn" type="date" min={today()} value={f.expiresOn} onChange={u('expiresOn')} /></div>
    {f.audience === 'ROLE' && <Select label="Access level" value={f.roleKey} onChange={u('roleKey')} options={[['EMPLOYEE', 'Employees'], ['ADMIN', 'School Administration'], ['SUPER_ADMIN', 'Super Administrators']]} />}
    {f.audience === 'DEPARTMENT' && <Field label="Departments">{() => <div className="grid gap-x-4 sm:grid-cols-2">{deps.data?.map((d) => <Check key={d.id} label={d.name} checked={f.departmentIds.includes(d.id)} onChange={(on) => u('departmentIds')(on ? [...f.departmentIds, d.id] : f.departmentIds.filter((x) => x !== d.id))} />)}</div>}</Field>}
    <Check label="This is a system maintenance notice" checked={f.maintenance} onChange={u('maintenance')} /></Form>;
}
export const Denied = () => { const nav = useNavigate(); return <div className="panel frame mx-auto max-w-2xl p-6 sm:p-10"><ProblemScreen p={{ code: 'ACCESS_DENIED', message: '' }} onBack={() => nav('/')} action="Go to my dashboard" /></div>; };
export const Missing = () => <Page title="Page not found"><p className="mb-4">This address does not exist in the system.</p><Link to="/" className="btn btn-primary">Go to my dashboard</Link></Page>;

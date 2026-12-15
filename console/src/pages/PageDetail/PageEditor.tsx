import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useIntl } from '@umijs/max'
import { Alert, App, Button, Flex, Grid, Input, Modal, Segmented, Typography } from 'antd'
import { memo, useDeferredValue, useEffect, useRef, useState } from 'react'
import { ApiError } from '@/api/client'
import { editPage } from '@/api/pages'
import type { Page } from '@/api/types'
import DiffView from '@/components/DiffView'
import Markdown from '@/components/Markdown'
import { formatRequestError } from '@/labels'
import submissionText from '@/locales/zh-CN'
import { dialogWidth } from '@/theme'

const Preview = memo(Markdown)
type Props = { initial: Page; current?: Page; writable: boolean; close: () => void }
type View = 'input' | 'preview' | 'compare'

export default function PageEditor({ initial, current, writable, close }: Props) {
  const { formatMessage: t } = useIntl()
  const { message, modal } = App.useApp()
  const client = useQueryClient()
  const wide = Boolean(Grid.useBreakpoint().lg)
  const [base, setBase] = useState(initial)
  const [title, setTitle] = useState(initial.title)
  const [body, setBody] = useState(initial.body)
  const [view, setView] = useState<View>(wide ? 'preview' : 'input')
  const [refreshing, setRefreshing] = useState(false)
  const request = useRef<{ payload: string; key: string } | null>(null)
  const changedTitle = title !== base.title
  const changedBody = body !== base.body
  const dirty = changedTitle || changedBody
  const stale = current && current.rev !== base.rev
  const reference = stale ? current : base
  const shownTitle = changedTitle ? title : reference.title
  const shownBody = changedBody ? body : reference.body
  const previewTitle = useDeferredValue(shownTitle)
  const previewBody = useDeferredValue(shownBody)
  const titleError = changedTitle && (!title.trim() || title.length > 512)
  const bodyError = changedBody && body.length > 100000
  const invalid = /\0|[\ud800-\udfff]/u.test(title + body)
  const mode = wide && view === 'input' ? 'preview' : view

  useEffect(() => {
    if (!dirty) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  useEffect(() => {
    if (stale) setView('compare')
  }, [stale])

  async function refresh() {
    setRefreshing(true)
    try {
      await client.invalidateQueries({ queryKey: ['page', initial.id] })
    } finally {
      setRefreshing(false)
    }
  }
  const save = useMutation({
    retry: false,
    mutationFn: () => {
      const proposed = { ...(changedTitle ? { title } : {}), ...(changedBody ? { body } : {}) }
      const payload = JSON.stringify([base.rev, proposed])
      if (request.current?.payload !== payload)
        request.current = { payload, key: crypto.getRandomValues(new Uint32Array(4)).join('-') }
      return editPage(base, proposed, request.current.key, submissionText['edit.reason'])
    },
    onSuccess: async () => {
      await Promise.all(
        ['page', 'memory', 'drafts', 'status', 'page-related', 'spaces'].map((key) =>
          client.invalidateQueries({ queryKey: [key] })
        )
      )
      void message.success(t({ id: 'edit.saved' }))
      close()
    },
    onError: async (error) => {
      if (error instanceof ApiError && [403, 404, 409].includes(error.status)) await refresh()
    }
  })
  const apiError = save.error instanceof ApiError ? save.error : undefined
  const conflict = apiError?.details?.context?.reason === 'conflict'
  const unavailable =
    current?.status !== 'active' ||
    (!writable && !conflict) ||
    apiError?.status === 403 ||
    apiError?.status === 404 ||
    apiError?.details?.reason === 'target_not_active'
  const disabled =
    !dirty ||
    !writable ||
    titleError ||
    bodyError ||
    invalid ||
    stale ||
    unavailable ||
    conflict ||
    save.isPending ||
    refreshing
  function cancel() {
    if (save.isPending) return
    if (!dirty) return close()
    modal.confirm({
      title: t({ id: 'edit.discardTitle' }),
      okText: t({ id: 'edit.discard' }),
      cancelText: t({ id: 'edit.keep' }),
      okButtonProps: { danger: true },
      autoFocusButton: 'cancel',
      onOk: close
    })
  }
  function publish() {
    if (disabled) return
    if (changedBody && !body.trim()) {
      modal.confirm({
        title: t({ id: 'edit.cleared' }),
        okText: t({ id: 'edit.save' }),
        autoFocusButton: 'cancel',
        onOk: () => save.mutate()
      })
    } else save.mutate()
  }
  const label = t({ id: 'edit.body' })
  return (
    <Modal
      open
      centered
      title={
        <Flex gap="small" align="center" wrap>
          {t({ id: 'edit.open' })}
          <Typography.Text type="secondary">
            {t({ id: 'edit.base' }, { rev: base.rev })}
          </Typography.Text>
        </Flex>
      }
      width={dialogWidth.editor}
      onCancel={cancel}
      closable={!save.isPending}
      mask={{ closable: false }}
      styles={{ body: { maxHeight: '72dvh', overflow: 'auto' } }}
      footer={
        <Flex align="center" wrap gap="small" justify="space-between">
          <Typography.Text type="secondary">
            {base.kind === 'fragment' ? t({ id: 'edit.promote' }) : t({ id: 'edit.effect' })}
          </Typography.Text>
          <Flex gap="small" className="ms-auto">
            <Button disabled={save.isPending} onClick={cancel}>
              {t({ id: 'edit.cancel' })}
            </Button>
            <Button
              type="primary"
              loading={save.isPending}
              disabled={Boolean(disabled)}
              onClick={publish}
            >
              {t({ id: 'edit.save' })}
            </Button>
          </Flex>
        </Flex>
      }
    >
      <Flex vertical gap="small">
        {unavailable ? (
          <Alert type="warning" showIcon title={t({ id: 'edit.locked' })} />
        ) : stale ? (
          <Alert
            type="warning"
            showIcon
            title={t({ id: 'edit.stale' }, { rev: reference.rev })}
            action={
              <Button
                disabled={!writable || refreshing || save.isPending}
                onClick={() => {
                  setTitle(shownTitle)
                  setBody(shownBody)
                  setBase(reference)
                  setView('compare')
                  save.reset()
                }}
              >
                {t({ id: 'edit.useLatest' }, { rev: reference.rev })}
              </Button>
            }
          />
        ) : conflict ? (
          <Alert
            type="warning"
            showIcon
            title={t({ id: 'edit.retry' })}
            action={
              <Button loading={refreshing} onClick={() => void refresh()}>
                {t({ id: 'common.retry' })}
              </Button>
            }
          />
        ) : save.error ? (
          <Alert
            type="error"
            showIcon
            title={apiError ? formatRequestError(apiError, t) : t({ id: 'edit.unknown' })}
          />
        ) : (
          base.rev !== initial.rev && (
            <Alert type="info" showIcon title={t({ id: 'edit.merged' })} />
          )
        )}
        <label htmlFor="memory-edit-title">{t({ id: 'edit.title' })}</label>
        <Input
          id="memory-edit-title"
          value={title}
          disabled={save.isPending}
          aria-invalid={titleError}
          status={titleError ? 'error' : undefined}
          onChange={(event) => setTitle(event.target.value)}
        />
        {(titleError || bodyError || invalid) && (
          <Alert
            type="error"
            showIcon
            title={
              titleError
                ? t({ id: 'edit.badTitle' })
                : bodyError
                  ? t({ id: 'edit.badBody' })
                  : t({ id: 'edit.invalid' })
            }
          />
        )}
        <Flex justify="space-between" align="center" wrap gap="small">
          {wide && <label htmlFor="memory-edit-body">{label} · Markdown</label>}
          <Segmented<View>
            aria-label={t({ id: 'edit.display' })}
            value={mode}
            onChange={setView}
            options={[
              ...(!wide ? [{ value: 'input' as const, label: t({ id: 'edit.input' }) }] : []),
              { value: 'preview', label: t({ id: 'edit.preview' }) },
              { value: 'compare', label: t({ id: 'edit.compare' }) }
            ]}
          />
        </Flex>
        <div className="memory-editor">
          {(wide || mode === 'input') && (
            <textarea
              id="memory-edit-body"
              aria-invalid={bodyError}
              aria-label={label}
              value={body}
              disabled={save.isPending}
              onChange={(event) => setBody(event.target.value)}
            />
          )}
          {mode !== 'input' && (
            <div key={mode} className="memory-edit-result">
              {mode === 'preview' ? (
                <>
                  <Typography.Title level={4}>{previewTitle}</Typography.Title>
                  <Preview title={previewTitle} body={previewBody} preview />
                </>
              ) : (
                <>
                  <Typography.Text strong>
                    {t({ id: 'edit.change' }, { rev: reference.rev })}
                  </Typography.Text>
                  <Typography.Paragraph type="secondary">
                    {t({ id: 'edit.diffHint' })}
                  </Typography.Paragraph>
                  {reference.title !== shownTitle && (
                    <DiffView before={reference.title} after={shownTitle} editing />
                  )}
                  {(reference.body !== shownBody || reference.title === shownTitle) && (
                    <DiffView before={reference.body} after={shownBody} editing />
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </Flex>
    </Modal>
  )
}

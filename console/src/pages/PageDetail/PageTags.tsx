import { EditOutlined } from '@ant-design/icons'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useIntl } from '@umijs/max'
import { Alert, App, Button, Checkbox, Flex, Modal, Select, Tag, Typography } from 'antd'
import { useState } from 'react'
import { ApiError } from '@/api/client'
import { getPage, setPageTags } from '@/api/pages'
import type { Page, TagState } from '@/api/types'
import { formatRequestError } from '@/labels'
import { dialogWidth } from '@/theme'

type Edit = { tags: string[]; locked: boolean; expected: TagState }

export default function PageTags({
  page,
  editable,
  notice,
  actions
}: {
  page: Page
  editable: boolean
  notice?: React.ReactNode
  actions?: React.ReactNode
}) {
  const { formatMessage } = useIntl()
  const client = useQueryClient()
  const { message } = App.useApp()
  const [edit, setEdit] = useState<Edit | null>(null)
  const [latest, setLatest] = useState<TagState | null>(null)
  const [refreshError, setRefreshError] = useState<unknown>(null)
  const missing = formatMessage({ id: 'common.unset' })

  const mutation = useMutation({
    mutationFn: (current: Edit) =>
      setPageTags(page.id, current.tags, current.locked, current.expected),
    onSuccess: async ({ tags, tags_locked }) => {
      client.setQueryData<Page>(
        ['page', page.id],
        (current) => current && { ...current, tags, tags_locked }
      )
      setEdit(null)
      void message.success(formatMessage({ id: 'common.saved' }))
      await Promise.all(
        ['page', 'memory', 'status', 'page-related'].map((key) =>
          client.invalidateQueries({ queryKey: key === 'page' ? [key, page.id] : [key] })
        )
      )
    },
    onError: async (error) => {
      if (!(error instanceof ApiError) || error.details?.reason !== 'tags_conflict') return
      setRefreshError(null)
      try {
        const { tags, tags_locked } = await getPage(page.id)
        setLatest({ tags, tags_locked })
      } catch (failure) {
        setRefreshError(failure)
      }
    }
  })

  const chips = (tags: string[]) =>
    tags.length ? tags.map((tag) => <Tag key={tag}>{tag}</Tag>) : missing
  const conflicting =
    mutation.error instanceof ApiError && mutation.error.details?.reason === 'tags_conflict'

  return (
    <Flex vertical gap="small" className="w-full">
      <Flex wrap="wrap" gap="small" align="center">
        <span>{chips(page.tags)}</span>
        {page.tags_locked && (
          <Typography.Text type="secondary">
            {formatMessage({ id: 'page.tagsLocked' })}
          </Typography.Text>
        )}
        {editable && (
          <Button
            size="small"
            type="text"
            aria-label={formatMessage({ id: 'page.editTags' })}
            icon={<EditOutlined />}
            onClick={() => {
              mutation.reset()
              setLatest(null)
              setRefreshError(null)
              setEdit({
                tags: page.tags,
                locked: true,
                expected: { tags: page.tags, tags_locked: page.tags_locked }
              })
            }}
          />
        )}
      </Flex>
      {!edit && notice}
      <Modal
        title={formatMessage({ id: 'page.editTags' })}
        width={dialogWidth.wide}
        open={edit !== null}
        onCancel={() => setEdit(null)}
        onOk={() => edit && mutation.mutate(edit)}
        okText={formatMessage({ id: 'common.save' })}
        okButtonProps={{ disabled: conflicting }}
        confirmLoading={mutation.isPending}
      >
        {edit && (
          <Flex vertical gap="middle">
            <Select
              mode="tags"
              aria-label={formatMessage({ id: 'page.tags' })}
              className="w-full"
              options={[]}
              value={edit.tags}
              onChange={(tags) => setEdit({ ...edit, tags })}
            />
            <Checkbox
              checked={edit.locked}
              onChange={(event) => setEdit({ ...edit, locked: event.target.checked })}
            >
              {formatMessage({ id: 'page.lockTagsOnSave' })}
            </Checkbox>
            {mutation.error && (
              <Alert
                type={conflicting ? 'warning' : 'error'}
                showIcon
                title={
                  conflicting
                    ? formatMessage({ id: 'page.tagsConflict' })
                    : mutation.error instanceof ApiError && mutation.error.status === 400
                      ? mutation.error.message
                      : formatRequestError(mutation.error, formatMessage)
                }
                description={
                  latest && conflicting ? (
                    <Flex wrap="wrap" gap="small" align="center">
                      <span>
                        {formatMessage({ id: 'page.latestTags' })} {chips(latest.tags)}
                      </span>
                      {latest.tags_locked && (
                        <span>{formatMessage({ id: 'page.tagsLocked' })}</span>
                      )}
                      <Button
                        size="small"
                        onClick={() => {
                          setEdit({ tags: latest.tags, locked: edit.locked, expected: latest })
                          setLatest(null)
                          mutation.reset()
                        }}
                      >
                        {formatMessage({ id: 'page.loadLatestTags' })}
                      </Button>
                    </Flex>
                  ) : refreshError ? (
                    formatRequestError(refreshError, formatMessage)
                  ) : undefined
                }
              />
            )}
            {actions}
            {notice}
          </Flex>
        )}
      </Modal>
    </Flex>
  )
}

import { EllipsisOutlined } from '@ant-design/icons'
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useIntl, useParams, useSearchParams } from '@umijs/max'
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Dropdown,
  Flex,
  Form,
  Grid,
  Input,
  Modal,
  Row,
  Select,
  Skeleton,
  Tag,
  Tooltip,
  Typography
} from 'antd'
import { useState } from 'react'
import { conversationByDraft } from '@/api/agent'
import { useSpaces } from '@/api/catalog'
import { ApiError, post } from '@/api/client'
import { getPage, retractPage, setPageKind, submitQualityFeedback } from '@/api/pages'
import { getSession } from '@/api/session'
import { useTaskCreation } from '@/api/tasks'
import type { Page, QualityFeedbackType, RelatedPage } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import Exception from '@/components/Exception'
import KindTag from '@/components/KindTag'
import Markdown from '@/components/Markdown'
import QueryError from '@/components/QueryError'
import { TaskCreated, TaskError } from '@/components/TaskNotice'
import { formatRequestError, formatSpace, requestErrorType, reviewReasonLabels } from '@/labels'
import submissionText from '@/locales/zh-CN'
import { semanticLabels } from '@/semantics'
import { formatDateTime } from '@/utils/datetime'
import PageTags from './PageTags'
import './style.css'
import { dialogWidth } from '@/theme'

type Props = { id: string }
const qualityTypes = ['wrong', 'stale', 'conflict', 'superseded'] as const

const PageContent: React.FC<Props> = ({ id }) => {
  const { formatMessage } = useIntl()
  const narrow = Grid.useBreakpoint().sm === false
  const [params] = useSearchParams()
  const listSearch = new URLSearchParams(params.get('from') ?? '').toString()
  const [feedbackRev, setFeedbackRev] = useState<number | null>(null)
  const [feedbackType, setFeedbackType] = useState<QualityFeedbackType>('wrong')
  const [feedbackNote, setFeedbackNote] = useState('')
  const [retractTarget, setRetractTarget] = useState<Pick<Page, 'id' | 'space' | 'rev'> | null>(
    null
  )
  const current = useQuery({
    queryKey: ['page', id],
    queryFn: ({ signal }) => getPage(id, signal)
  })
  const failed = current.error instanceof ApiError ? current.error.status : null
  const page = current.data
  const draftId = page?.origin.kind === 'draft' ? page.origin.draft_id : undefined
  const conversation = useQuery({
    queryKey: ['draft-conversation', draftId],
    queryFn: draftId ? ({ signal }) => conversationByDraft(draftId, signal) : skipToken
  })
  const related = useQuery({
    queryKey: ['page-related', id, page?.rev],
    enabled: Boolean(page && page.status !== 'deleted'),
    queryFn: ({ signal }) =>
      post<{ items: RelatedPage[] }>('/page/related', { id }, signal).then(
        ({ result }) => result.items
      )
  })
  const spaces = useSpaces()
  const canRetract =
    page &&
    page.status !== 'deleted' &&
    spaces.data?.some(({ access, space }) => access === 'write' && space === page.space)
  const showTasks = canRetract && page?.status === 'active'
  const task = useTaskCreation()
  const [correctOpen, setCorrectOpen] = useState(false)
  const [instruction, setInstruction] = useState('')
  const client = useQueryClient()
  const { message } = App.useApp()
  const reasonLabels = reviewReasonLabels(formatMessage)
  const feedback = useMutation({
    mutationFn: (rev: number) => submitQualityFeedback(id, rev, feedbackType, feedbackNote),
    onSuccess: async () => {
      setFeedbackRev(null)
      void message.success(formatMessage({ id: 'feedback.saved' }))
      await Promise.all([
        client.invalidateQueries({ queryKey: ['page', id] }),
        client.invalidateQueries({ queryKey: ['memory'] }),
        client.invalidateQueries({ queryKey: ['tasks'] }),
        client.invalidateQueries({ queryKey: ['status'] })
      ])
    }
  })
  const feedbackErrorLabels: Record<string, string> = {
    not_found: formatMessage({ id: 'feedback.errorNotFound' }),
    space_read_only: formatMessage({ id: 'feedback.errorForbidden' })
  }
  const feedbackErrorReason =
    feedback.error instanceof ApiError ? feedback.error.details?.reason : undefined
  const retract = useMutation({
    mutationFn: async (target: Pick<Page, 'id' | 'space' | 'rev'>) => {
      await retractPage(
        target,
        submissionText['page.retract'],
        submissionText['page.retractReason']
      )
    },
    onSuccess: () => {
      void message.success(formatMessage({ id: 'page.retractNotice' }))
    },
    onSettled: async () => {
      setRetractTarget(null)
      await Promise.all(
        ['drafts', 'page', 'memory', 'spaces', 'status', 'page-related'].map((key) =>
          client.invalidateQueries({ queryKey: [key] })
        )
      )
    }
  })
  const setKind = useMutation({
    mutationFn: async ({
      target,
      kind
    }: {
      target: Pick<Page, 'id' | 'space' | 'rev'>
      kind: 'rule' | 'knowledge'
    }) => {
      const label = submissionText[kind === 'rule' ? 'page.pin' : 'page.unpin']
      await setPageKind(target, kind, label, label)
      return kind
    },
    onSuccess: (kind) => {
      void message.success(
        formatMessage({ id: kind === 'rule' ? 'page.pinNotice' : 'page.unpinNotice' })
      )
    },
    onError: (error) => {
      void message.error(error.message)
    },
    onSettled: async () => {
      await Promise.all(
        ['drafts', 'page', 'memory', 'status'].map((key) =>
          client.invalidateQueries({ queryKey: [key] })
        )
      )
    }
  })
  const retractDetails = retract.error instanceof ApiError ? retract.error.details : undefined
  const retractReason =
    retractDetails?.reason === 'publication_failed'
      ? retractDetails.context?.reason
      : retractDetails?.reason
  const retractError =
    retract.error instanceof ApiError
      ? (typeof retractReason === 'string' && reasonLabels[retractReason]) || retract.error.message
      : undefined
  const semantics = semanticLabels(formatMessage)
  const ownSpace = `user:${getSession()?.username}`
  const unset = formatMessage({ id: 'common.unset' })

  const feedbackLabels: Record<QualityFeedbackType, string> = {
    wrong: formatMessage({ id: 'feedback.wrong' }),
    stale: formatMessage({ id: 'feedback.stale' }),
    conflict: formatMessage({ id: 'feedback.conflict' }),
    superseded: formatMessage({ id: 'feedback.superseded' })
  }

  if (failed === 403) {
    return <Exception status="403" />
  }
  if (failed === 400 || failed === 404) {
    return <Exception status="404" />
  }
  const negativeFeedback = qualityTypes.some((type) => (page?.feedback[type] ?? 0) > 0)
  const notedFeedback = (page?.noted_quality_feedback ?? 0) > 0
  const feedbackSummary = qualityTypes
    .filter((type) => (page?.feedback[type] ?? 0) > 0)
    .map((type) => `${feedbackLabels[type]} ×${page?.feedback[type]}`)
    .join(' · ')
  const evidence = page?.evidence_snippet ?? undefined
  const origin =
    page &&
    (page.origin.kind === 'draft' ? (
      <Flex vertical align="start">
        <Tooltip title={evidence}>
          <Link to={`/drafts/${page.origin.draft_id}`}>{page.origin.submitter?.name ?? unset}</Link>
        </Tooltip>
        {conversation.data && (
          <Link to={`/agents/conversations/${conversation.data.id}`}>
            {formatMessage({ id: 'page.reviewProcess' })}
          </Link>
        )}
      </Flex>
    ) : page.origin.kind === 'hidden' ? (
      formatMessage({ id: 'page.sourceHidden' })
    ) : (
      formatMessage({ id: 'page.sourceSystem' })
    ))

  function openCorrection() {
    task.reset()
    setInstruction('')
    setCorrectOpen(true)
  }

  const title = page?.title ?? formatMessage({ id: 'menu.memory.page' })
  const showSpace = Boolean(page && page.space !== ownSpace)
  const tags =
    page && (page.kind !== 'knowledge' || page.status !== 'active') ? (
      <>
        {page.kind !== 'knowledge' && <KindTag kind={page.kind} />}
        {page.status !== 'active' && (
          <Tag color={semantics.status[page.status].color}>
            {semantics.status[page.status].label}
          </Tag>
        )}
      </>
    ) : undefined
  return (
    <ConsolePage
      title={
        <span className="app-doc-title">
          {title}
          {narrow && tags && <span className="app-doc-title-tags">{tags}</span>}
        </span>
      }
      className="app-doc"
      breadcrumb={{
        items: [
          {
            title: (
              <Link to={listSearch ? `/memory?${listSearch}` : '/memory'}>
                {formatMessage({ id: 'menu.memory.library' })}
              </Link>
            )
          },
          { title }
        ]
      }}
      tags={narrow ? undefined : tags}
      extra={
        page && (
          <Flex gap="small" wrap="wrap">
            {showTasks && (
              <Tooltip title={formatMessage({ id: 'task.correctHint' })}>
                <Button disabled={task.isPending} onClick={openCorrection}>
                  {formatMessage({ id: 'page.organize' })}
                </Button>
              </Tooltip>
            )}
            {page.status !== 'deleted' && (
              <Tooltip title={formatMessage({ id: 'feedback.markHint' })}>
                <Button
                  loading={feedback.isPending}
                  onClick={() => {
                    feedback.reset()
                    setFeedbackType('wrong')
                    setFeedbackNote('')
                    setFeedbackRev(page.rev)
                  }}
                >
                  {formatMessage({ id: 'feedback.mark' })}
                </Button>
              </Tooltip>
            )}
            {canRetract && (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [
                    page.status === 'active'
                      ? {
                          key: 'kind',
                          label: formatMessage({
                            id: page.kind === 'rule' ? 'page.unpin' : 'page.pin'
                          })
                        }
                      : null,
                    { key: 'retract', label: formatMessage({ id: 'page.retract' }), danger: true }
                  ],
                  onClick: ({ key }) => {
                    const target = { id: page.id, space: page.space, rev: page.rev }
                    if (key === 'kind')
                      setKind.mutate({ target, kind: page.kind === 'rule' ? 'knowledge' : 'rule' })
                    else setRetractTarget(target)
                  }
                }}
              >
                <Button
                  aria-label={formatMessage({ id: 'common.actions' })}
                  icon={<EllipsisOutlined />}
                  loading={retract.isPending || setKind.isPending}
                />
              </Dropdown>
            )}
          </Flex>
        )
      }
    >
      <Modal
        open={Boolean(showTasks && correctOpen)}
        width={dialogWidth.wide}
        title={formatMessage({ id: 'page.organize' })}
        okText={formatMessage({ id: 'page.organize' })}
        okButtonProps={{ disabled: !instruction.trim() && !notedFeedback }}
        confirmLoading={task.isPending}
        onOk={() =>
          task.mutate(
            { kind: 'correct', page_ids: [id], instruction: instruction.trim() || undefined },
            { onSuccess: () => setCorrectOpen(false) }
          )
        }
        onCancel={() => {
          if (!task.isPending) {
            task.reset()
            setCorrectOpen(false)
          }
        }}
      >
        <Flex vertical gap="small">
          {negativeFeedback && (
            <Typography.Text type="secondary">
              {formatMessage(
                { id: notedFeedback ? 'task.feedbackNoted' : 'task.feedbackWithoutNote' },
                { list: feedbackSummary }
              )}
            </Typography.Text>
          )}
          <Input.TextArea
            aria-label={formatMessage({ id: 'task.instruction' })}
            placeholder={formatMessage({ id: 'task.instruction' })}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            maxLength={2000}
            rows={4}
          />
          {task.error && <TaskError error={task.error} />}
        </Flex>
      </Modal>
      <Modal
        open={Boolean(canRetract && retractTarget)}
        width={dialogWidth.form}
        title={formatMessage({ id: 'page.retractConfirm' })}
        okText={formatMessage({ id: 'page.retract' })}
        okButtonProps={{ danger: true }}
        confirmLoading={retract.isPending}
        onOk={() => {
          if (canRetract && retractTarget) retract.mutate(retractTarget)
        }}
        onCancel={() => {
          if (!retract.isPending) setRetractTarget(null)
        }}
      >
        {formatMessage({ id: 'page.retractDescription' })}
      </Modal>
      <Modal
        open={feedbackRev !== null}
        width={dialogWidth.form}
        title={formatMessage({ id: 'feedback.mark' })}
        okText={formatMessage({ id: 'feedback.submit' })}
        confirmLoading={feedback.isPending}
        onOk={() => feedbackRev !== null && feedback.mutate(feedbackRev)}
        onCancel={() => {
          if (!feedback.isPending) setFeedbackRev(null)
        }}
      >
        <Form layout="vertical" disabled={feedback.isPending}>
          <Form.Item label={formatMessage({ id: 'feedback.type' })} htmlFor="feedback-type">
            <Select
              id="feedback-type"
              value={feedbackType}
              options={qualityTypes.map((value) => ({ value, label: feedbackLabels[value] }))}
              onChange={setFeedbackType}
            />
          </Form.Item>
          <Form.Item label={formatMessage({ id: 'feedback.note' })} htmlFor="feedback-note">
            <Input.TextArea
              id="feedback-note"
              value={feedbackNote}
              maxLength={4096}
              onChange={(event) => setFeedbackNote(event.target.value)}
            />
          </Form.Item>
        </Form>
        {feedback.error && (
          <Alert
            type="error"
            showIcon
            title={
              (feedbackErrorReason && Object.hasOwn(feedbackErrorLabels, feedbackErrorReason)
                ? feedbackErrorLabels[feedbackErrorReason]
                : undefined) ?? formatMessage({ id: 'feedback.error' })
            }
          />
        )}
      </Modal>
      <Row gutter={[16, 16]} align="top">
        <Col xs={24} lg={16}>
          <div className="app-stack">
            {task.isSuccess && <TaskCreated />}
            {task.error && !correctOpen && <TaskError error={task.error} />}
            {retract.error && (
              <Alert
                type="error"
                showIcon
                title={retractError || formatRequestError(retract.error, formatMessage)}
                description={
                  retractError ? requestErrorType(retract.error, formatMessage) : undefined
                }
              />
            )}
            {current.isPending && (
              <Card variant="borderless" size="small">
                <Skeleton active paragraph={{ rows: 8 }} />
              </Card>
            )}
            {current.error && (
              <QueryError error={current.error} retry={() => void current.refetch()} />
            )}
            {page?.superseded_by && (
              <Alert
                type="info"
                showIcon
                title={
                  page.superseded_by.status === 'deleted' ? (
                    formatMessage({ id: 'task.supersededDeleted' })
                  ) : (
                    <Link to={`/memory/${page.superseded_by.id}`}>
                      {formatMessage(
                        { id: 'task.superseded' },
                        { target: page.superseded_by.title }
                      )}
                    </Link>
                  )
                }
              />
            )}
            {page && (
              <>
                {negativeFeedback && (
                  <Alert
                    type={semantics.negativeFeedback.color}
                    showIcon
                    title={semantics.negativeFeedback.label}
                    action={
                      showTasks && (
                        <Tooltip title={formatMessage({ id: 'task.correctHint' })}>
                          <Button size="small" disabled={task.isPending} onClick={openCorrection}>
                            {formatMessage({ id: 'page.organize' })}
                          </Button>
                        </Tooltip>
                      )
                    }
                  />
                )}
                <Card variant="borderless" className="app-doc-body">
                  <Markdown body={page.body} title={page.title} withToc />
                </Card>
                {Boolean(related.data?.length) && (
                  <Card variant="borderless" title={formatMessage({ id: 'page.related' })}>
                    <ul className="app-results">
                      {related.data?.map(({ id, title }) => (
                        <li key={id}>
                          <Link to={`/memory/${id}${params.size ? `?${params}` : ''}`}>
                            {title}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </Card>
                )}
              </>
            )}
          </div>
        </Col>
        {page && (
          <Col xs={24} lg={8} className="conversation-replay-side">
            <Card variant="borderless" title={formatMessage({ id: 'page.info' })}>
              <Descriptions
                column={1}
                size="small"
                items={[
                  {
                    key: 'projects',
                    label: formatMessage({ id: 'memory.project' }),
                    children:
                      page.projects.join(formatMessage({ id: 'common.listSeparator' })) || unset
                  },
                  ...(showSpace
                    ? [
                        {
                          key: 'space',
                          label: formatMessage({ id: 'memory.space' }),
                          children: formatSpace(page.space, formatMessage)
                        }
                      ]
                    : []),
                  { key: 'rev', label: formatMessage({ id: 'page.version' }), children: page.rev },
                  {
                    key: 'updatedAt',
                    label: formatMessage({ id: 'page.updatedAt' }),
                    children: formatDateTime(page.updated_at)
                  },
                  {
                    key: 'recalls',
                    label: formatMessage({ id: 'page.recalls30d' }),
                    children: page.recalls_30d
                  },
                  { key: 'source', label: formatMessage({ id: 'page.source' }), children: origin },
                  {
                    key: 'tags',
                    label: formatMessage({ id: 'page.tags' }),
                    children: (
                      <PageTags
                        page={page}
                        editable={Boolean(showTasks)}
                        actions={
                          showTasks && (
                            <>
                              <Tooltip title={formatMessage({ id: 'task.refreshTagsHint' })}>
                                <Button
                                  size="small"
                                  type="link"
                                  className="self-start"
                                  disabled={correctOpen}
                                  loading={task.isPending && !correctOpen}
                                  onClick={() =>
                                    task.mutate({ kind: 'refresh_tags', page_ids: [id] })
                                  }
                                >
                                  {formatMessage({ id: 'task.refresh_tags' })}
                                </Button>
                              </Tooltip>
                              {task.variables?.kind === 'refresh_tags' && task.isSuccess && (
                                <TaskCreated />
                              )}
                              {task.variables?.kind === 'refresh_tags' && task.error && (
                                <TaskError error={task.error} />
                              )}
                            </>
                          )
                        }
                      />
                    )
                  }
                ]}
              />
            </Card>
          </Col>
        )}
      </Row>
    </ConsolePage>
  )
}

const PageDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>()
  return id ? <PageContent key={id} id={id} /> : null
}

export default PageDetail

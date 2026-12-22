import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useIntl, useParams, useSearchParams } from '@umijs/max'
import {
  Alert,
  App,
  Button,
  Card,
  Collapse,
  Descriptions,
  Empty,
  Flex,
  Grid,
  Input,
  Popconfirm,
  Skeleton,
  Tag,
  Typography
} from 'antd'
import type { TextAreaRef } from 'antd/es/input/TextArea'
import { useRef, useState } from 'react'
import { conversationByDraft } from '@/api/agent'
import { ApiError, post } from '@/api/client'
import type { Decision, Draft } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import ConversationReplay, { useConversationReplay } from '@/components/ConversationReplay'
import { replayRuns } from '@/components/ConversationReplay/messages'
import DiffView from '@/components/DiffView'
import KindTag from '@/components/KindTag'
import Markdown from '@/components/Markdown'
import QueryError from '@/components/QueryError'
import {
  formatRequestError,
  formatSpace,
  modelOutcomeLabels,
  operationLabels,
  reviewReasonLabels
} from '@/labels'
import submissionText from '@/locales/zh-CN'
import { semanticLabels } from '@/semantics'
import { formatDateTime } from '@/utils/datetime'
import ConsolidateComparison from '../ConsolidateComparison'
import DraftComparison from '../DraftComparison'
import OrganizeComparison from '../OrganizeComparison'
import QueueLinks from '../QueueLinks'
import {
  draftTitle,
  isOpen,
  type ReviewAction,
  refreshReviewQueries,
  requeueDrafts,
  reviewDraft
} from '../queue'

type Tab = 'content' | 'review' | 'evidence'
type Busy = ReviewAction | 'overrule' | 'requeue'
type Props = { id: string }

const DraftDetail: React.FC<Props> = ({ id }) => {
  const { formatMessage } = useIntl()
  const detail = useQuery<Draft>({
    queryKey: ['draft', id],
    refetchInterval: ({ state }) => (state.data?.state === 'pending' ? 30_000 : false),
    queryFn: ({ signal }) => post<Draft>('/draft/get', { id }, signal).then(({ result }) => result)
  })

  const inaccessible =
    detail.error instanceof ApiError && [401, 403, 404].includes(detail.error.status)
  if (detail.data && !inaccessible) {
    return (
      <DraftContent
        draft={detail.data}
        refreshError={detail.error}
        retry={() => void detail.refetch()}
        reload={async () => (await detail.refetch({ throwOnError: true })).data}
      />
    )
  }

  return (
    <ConsolePage title={formatMessage({ id: 'draft.detail' })}>
      {detail.error ? (
        <QueryError error={detail.error} retry={() => void detail.refetch()} />
      ) : (
        <Card variant="borderless">
          <Skeleton active />
        </Card>
      )}
    </ConsolePage>
  )
}

const DraftContent: React.FC<{
  draft: Draft
  refreshError: Error | null
  retry: () => void
  reload: () => Promise<Draft | undefined>
}> = ({ draft, refreshError, reload, retry }) => {
  const { formatMessage } = useIntl()
  const [params] = useSearchParams()
  const listSearch = new URLSearchParams(params.get('from') ?? '').toString()
  const listPath = listSearch ? `/drafts?${listSearch}` : '/drafts'
  const client = useQueryClient()
  const { message } = App.useApp()
  const [tab, setTab] = useState<Tab>('content')
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<Busy>()
  const running = useRef(false)
  const reasonInput = useRef<TextAreaRef>(null)
  const semantics = semanticLabels(formatMessage)
  const ops = operationLabels(formatMessage)
  const decisionReasons = reviewReasonLabels(formatMessage)
  const modelOutcomes = modelOutcomeLabels(formatMessage)
  const unset = formatMessage({ id: 'common.unset' })
  const datetime = formatDateTime
  const { decision, followup_draft: followup, id } = draft
  const conversation = useQuery({
    queryKey: ['draft-conversation', id, draft.state, draft.review_attempts],
    queryFn: ({ signal }) => conversationByDraft(id, signal),
    enabled: tab === 'review'
  })
  const replay = useConversationReplay(tab === 'review' ? conversation.data?.id : undefined)
  const kind = draft.kind ?? draft.proposed.kind
  const priorReview = decision?.prior_review
  const revision = decision?.revision ?? priorReview?.revision
  const state = semantics.draft_state[draft.state]
  const title = draftTitle(draft, formatMessage({ id: 'draft.untitled' }))

  function pageLink(id: string) {
    const title = draft.page_titles[id]
    return title ? (
      <Link to={`/memory/${id}`}>{title}</Link>
    ) : (
      formatMessage({ id: 'draft.hiddenPage' })
    )
  }

  function decisionSummary(note: Decision) {
    const channel = note.reviewer_type
    const internal = channel === 'ai' || channel === 'rule'
    const publicationConflict =
      note === decision &&
      draft.state === 'rejected' &&
      (note.reason === 'conflict' || note.reason === 'target_not_active')
    const reviewer =
      channel === 'rule'
        ? semantics.reviewer.rule
        : (note.reviewer?.name ??
          (channel === 'ai' ? formatMessage({ id: 'reviewer.ai' }) : undefined))
    return [
      {
        key: 'reason',
        label: formatMessage({ id: 'draft.reason' }),
        children:
          internal || publicationConflict
            ? (decisionReasons[note.reason] ?? note.reason)
            : note.reason
      },
      {
        key: 'reviewer',
        label: formatMessage({ id: 'draft.reviewer' }),
        children: note.model_outcome
          ? formatMessage(
              { id: 'draft.reviewerConclusion' },
              {
                reviewer,
                outcome: modelOutcomes[note.model_outcome]
              }
            )
          : reviewer
      }
    ]
  }

  function decisionItems(note: Decision) {
    const decidedAt = draft.decided_at
    const failure = note.failure?.category ?? draft.review_error
    return [
      ...decisionSummary(note),
      ...(decidedAt
        ? [
            {
              key: 'decided',
              label: formatMessage({ id: 'draft.decidedAt' }),
              children: datetime(decidedAt)
            }
          ]
        : []),
      ...(failure
        ? [
            {
              key: 'failure',
              label: formatMessage({ id: 'draft.reviewFailure' }),
              children: decisionReasons[failure] ?? failure
            }
          ]
        : []),
      ...(note.duplicate_of
        ? [
            {
              key: 'duplicate',
              label: formatMessage({ id: 'draft.duplicateOf' }),
              children: pageLink(note.duplicate_of)
            }
          ]
        : []),
      ...(note.target_page_id
        ? [
            {
              key: 'merge-target',
              label: formatMessage({ id: 'draft.mergeTarget' }),
              children: pageLink(note.target_page_id)
            }
          ]
        : []),
      ...(note.conflicts_with?.length
        ? [
            {
              key: 'conflicts',
              label: formatMessage({ id: 'draft.conflictsWith' }),
              children: (
                <Flex vertical gap="small">
                  {note.conflicts_with.map((id) => (
                    <span key={id}>{pageLink(id)}</span>
                  ))}
                </Flex>
              )
            }
          ]
        : [])
    ]
  }

  const { xl } = Grid.useBreakpoint()
  const [manual, setManual] = useState(false)
  const errored = draft.state === 'pending' && Boolean(draft.review_error)
  const canTakeOver = errored && draft.can_review === true
  const queued = draft.state === 'queued_human'
  const canReview =
    !refreshError && ((draft.can_review === true && queued) || (canTakeOver && manual))
  const overruleCandidate =
    draft.state === 'rejected' &&
    decision?.reviewer_type === 'ai' &&
    draft.op !== 'delete' &&
    draft.can_review === true
  const originals = draft.consolidate_pages ?? []
  const target = originals.find((page) => page.id === draft.target_page_id)
  const merging = draft.op === 'consolidate'
  const deleting = draft.op === 'delete'
  const staleGroup =
    merging &&
    (isOpen(draft) || overruleCandidate) &&
    (!target || originals.length < 2 || originals.some((page) => page.body === undefined))
  const confirmTitle = merging
    ? formatMessage(
        { id: 'draft.mergeConfirm' },
        {
          title: target?.title || draft.target_title || title,
          count: Math.max(0, originals.length - 1)
        }
      )
    : deleting
      ? formatMessage({ id: 'draft.deleteConfirm' }, { title: draft.target_title || title })
      : undefined
  const approveButton = (
    <Button
      type="primary"
      danger={deleting}
      loading={busy === 'approve'}
      disabled={Boolean(busy) || staleGroup}
      onClick={confirmTitle ? undefined : () => void act('approve')}
    >
      {merging
        ? formatMessage({ id: 'draft.approveMerge' })
        : deleting
          ? formatMessage({ id: 'draft.approveDeletion' })
          : formatMessage({ id: 'draft.approve' })}
    </Button>
  )

  const canOverrule = !refreshError && overruleCandidate && !staleGroup
  const canViewPage = draft.state === 'approved' && draft.op !== 'delete' && draft.page_id

  async function act(action: Busy) {
    if (running.current) return
    const approval = action === 'approve' || action === 'reject'
    const text = action === 'reject' && staleGroup ? 'conflict' : reason.trim()
    if (action === 'reject' && !text) {
      setReasonError(formatMessage({ id: 'draft.reasonRequired' }))
      reasonInput.current?.focus()
      return
    }
    running.current = true
    setBusy(action)
    setError(undefined)
    try {
      if (merging && action !== 'requeue') {
        const latest = await reload()
        if (
          !latest ||
          latest.state !== draft.state ||
          latest.can_review !== true ||
          latest.target_page_id !== draft.target_page_id ||
          latest.consolidate_pages?.length !== originals.length ||
          originals.some((page, i) => {
            const next = latest.consolidate_pages?.[i]
            return (
              !next ||
              next.id !== page.id ||
              next.base_rev !== page.base_rev ||
              next.body !== page.body
            )
          })
        ) {
          setError(formatMessage({ id: 'draft.checkAgain' }))
          return
        }
      }
      if (action === 'requeue') {
        const result = await requeueDrafts([id])
        if (!result.requeued.includes(id)) {
          setError(formatMessage({ id: 'draft.requeueSkipped' }))
        } else {
          client.setQueryData<Draft>(
            ['draft', id],
            (current) =>
              current && {
                ...current,
                state: 'pending',
                decision: null,
                page_id: null,
                decided_at: null,
                review_attempts: 0,
                review_judgment_failures: 0,
                review_retry_at: null,
                review_error: null
              }
          )
        }
      } else {
        const result = await reviewDraft(
          id,
          action,
          action === 'overrule'
            ? submissionText['draft.overruleReason']
            : text || submissionText['draft.defaultApprovalReason']
        )
        client.setQueryData<Draft>(
          ['draft', id],
          (current) =>
            current && {
              ...current,
              state: result.state,
              decision: result.decision,
              page_id: result.page_id
            }
        )
        if (
          action === 'reject' &&
          merging &&
          result.decision.reason === 'conflict' &&
          (staleGroup || text !== 'conflict')
        ) {
          void message.warning(formatMessage({ id: 'draft.conflictOutcome' }))
        } else if (action === 'approve' && result.state === 'rejected') {
          setError(
            formatMessage(
              { id: 'draft.reviewFailed' },
              {
                message: result.message,
                reason: decisionReasons[result.decision.reason] ?? result.decision.reason
              }
            )
          )
        } else {
          void message.success(
            action === 'overrule'
              ? formatMessage({ id: 'draft.overruleNotice' })
              : result.state === 'rejected'
                ? formatMessage({ id: 'draft.rejectedNotice' })
                : formatMessage({ id: 'draft.approvedNotice' })
          )
        }
      }
      setManual(false)
      setReason('')
      setReasonError(undefined)
      setTab('review')
      refreshReviewQueries(client, [id])
    } catch (cause) {
      if (cause instanceof ApiError) {
        const field = approval && cause.details?.fields?.find(({ field }) => field === 'reason')
        if (field) setReasonError(field.message || field.reason)
        if (cause.status === 409 || cause.status === 403 || cause.status === 404)
          refreshReviewQueries(client, [id])
      }
      if (action === 'overrule') {
        const conflicts: Record<string, string> = {
          ...decisionReasons,
          draft_delete_cannot_overrule: formatMessage({ id: 'draft.deleteCannotOverrule' }),
          draft_not_ai_rejected: formatMessage({ id: 'draft.notAiRejected' })
        }
        const details = cause instanceof ApiError ? cause.details : undefined
        const conflict =
          details?.reason === 'publication_failed' ? details.context?.reason : details?.reason
        const detail = formatRequestError(
          cause,
          formatMessage,
          typeof conflict === 'string' ? conflicts[conflict] : undefined
        )
        setError(formatMessage({ id: 'draft.overruleFailed' }, { reason: detail }))
      } else {
        setError(
          cause instanceof ApiError && cause.details?.reason === 'draft_already_decided'
            ? formatMessage({ id: 'draft.pendingConflict' })
            : formatRequestError(cause, formatMessage)
        )
      }
    } finally {
      setBusy(undefined)
      running.current = false
    }
  }

  const summary = [
    {
      key: 'space',
      label: formatMessage({ id: 'memory.space' }),
      children: formatSpace(draft.space, formatMessage)
    },
    {
      key: 'author',
      label: formatMessage({ id: 'draft.submitter' }),
      children: draft.task ? (
        <Link to={`/tasks?id=${draft.task.id}`}>
          {formatMessage({ id: 'task.attribution' }, { name: draft.submitter.name })}
        </Link>
      ) : (
        draft.submitter.name
      )
    },
    {
      key: 'created',
      label: formatMessage({ id: 'draft.submittedAt' }),
      children: datetime(draft.created_at)
    },
    {
      key: 'projects',
      label: formatMessage({ id: 'memory.project' }),
      children: draft.projects.join(formatMessage({ id: 'common.listSeparator' })) || unset
    },
    {
      key: 'operation',
      label: formatMessage({ id: 'draft.operation' }),
      children: ops[draft.op]
    },
    ...(draft.review_attempts > 0
      ? [
          {
            key: 'review-attempts',
            label: formatMessage({ id: 'draft.retryCount' }),
            children: (
              <Flex vertical>
                {draft.review_attempts}
                {draft.state === 'pending' && (
                  <Typography.Text type="secondary">
                    {formatMessage(
                      { id: 'draft.judgmentFailures' },
                      { count: draft.review_judgment_failures, limit: draft.review_judgment_limit }
                    )}
                    {draft.review_retry_at && (
                      <>
                        {' · '}
                        {formatMessage(
                          { id: 'draft.nextReviewAt' },
                          { time: datetime(draft.review_retry_at) }
                        )}
                      </>
                    )}
                  </Typography.Text>
                )}
              </Flex>
            )
          }
        ]
      : [])
  ]
  const details = [
    ...(draft.op === 'delete' && draft.proposed.reason
      ? [
          {
            key: 'delete-reason',
            label: formatMessage({ id: 'draft.deleteReason' }),
            children: draft.proposed.reason
          }
        ]
      : []),
    ...(draft.target_page_id
      ? [
          {
            key: 'target',
            label: formatMessage({ id: 'draft.target' }),
            children: (
              <Link to={`/memory/${draft.target_page_id}`}>{draft.target_title ?? unset}</Link>
            )
          }
        ]
      : [])
  ]

  const decisionCard = (
    <Card
      variant="borderless"
      title={
        decision?.reason === 'ai_failed'
          ? formatMessage({ id: 'draft.modelReviewRejected' })
          : formatMessage({ id: 'draft.outcome' })
      }
    >
      <Flex vertical gap="middle">
        <Descriptions
          size="small"
          column={{ xs: 1, sm: 2, lg: 3 }}
          items={[
            ...(decision
              ? decisionItems(decision)
              : [
                  {
                    key: 'state',
                    label: formatMessage({ id: 'draft.filter' }),
                    children: state.label
                  }
                ]),
            ...((!decision || draft.state === 'queued_human') && draft.review_error
              ? [
                  {
                    key: 'last-error',
                    label: formatMessage({ id: 'draft.reviewFailure' }),
                    children: decisionReasons[draft.review_error] ?? draft.review_error
                  }
                ]
              : []),
            ...(followup
              ? [
                  {
                    key: 'followup',
                    label: formatMessage({ id: 'draft.followup' }),
                    children: (
                      <Link to={`/drafts/${followup.id}${params.size ? `?${params}` : ''}`}>
                        {followup.title || followup.id.slice(0, 8)}
                      </Link>
                    )
                  }
                ]
              : []),
            ...details
          ]}
        />
        {priorReview && (
          <Collapse
            size="small"
            items={[
              {
                key: 'previous',
                label: formatMessage({ id: 'draft.priorReview' }),
                children: (
                  <Descriptions
                    size="small"
                    column={{ xs: 1, sm: 2 }}
                    items={decisionSummary(priorReview)}
                  />
                )
              }
            ]}
          />
        )}
      </Flex>
    </Card>
  )

  return (
    <ConsolePage
      title={<span className="app-doc-title">{title}</span>}
      className="app-doc"
      breadcrumb={{
        items: [
          { title: <Link to={listPath}>{formatMessage({ id: 'menu.memory.drafts' })}</Link> },
          { title }
        ]
      }}
      tags={[
        <Tag key="state" color={errored ? 'error' : state.color}>
          {errored ? formatMessage({ id: 'draft.reviewError' }) : state.label}
        </Tag>,
        ...(kind ? [<KindTag key="kind" kind={kind} />] : [])
      ]}
      extra={
        <Flex gap="small" wrap="wrap">
          {xl && params.has('from') && !busy && (!reason || !isOpen(draft)) && (
            <QueueLinks id={id} from={listSearch} />
          )}
          {canOverrule && (
            <Popconfirm
              title={merging ? confirmTitle : formatMessage({ id: 'draft.overruleConfirm' })}
              styles={{
                root: { maxWidth: 'min(26rem, calc(100vw - 2rem))', overflowWrap: 'anywhere' }
              }}
              okText={formatMessage({ id: 'draft.overrule' })}
              destroyOnHidden
              onConfirm={() => void act('overrule')}
            >
              <Button loading={busy === 'overrule'} disabled={Boolean(busy)}>
                {formatMessage({ id: 'draft.overrule' })}
              </Button>
            </Popconfirm>
          )}
          {canViewPage && (
            <Link to={`/memory/${draft.page_id}`}>
              {formatMessage({ id: 'draft.viewPublishedPage' })}
            </Link>
          )}
        </Flex>
      }
      content={<Descriptions column={{ xs: 1, sm: 2, lg: 3 }} items={summary} />}
      tabActiveKey={tab}
      onTabChange={(key) => setTab(key as Tab)}
      tabList={[
        { key: 'content', tab: formatMessage({ id: 'draft.content' }) },
        { key: 'review', tab: formatMessage({ id: 'page.reviewProcess' }) },
        { key: 'evidence', tab: formatMessage({ id: 'draft.evidence' }) }
      ]}
    >
      {error && <Alert title={error} type="error" showIcon />}
      {refreshError && <QueryError error={refreshError} retry={retry} />}
      {followup && (
        <Alert
          type="info"
          showIcon
          title={formatMessage({ id: 'draft.mergedHint' })}
          action={
            <Link to={`/drafts/${followup.id}${params.size ? `?${params}` : ''}`}>
              {formatMessage({ id: 'draft.continueDraft' })}
            </Link>
          }
        />
      )}
      {isOpen(draft) && draft.can_review === false && (
        <Alert showIcon type="info" title={formatMessage({ id: 'draft.readonly' })} />
      )}
      {errored && draft.review_error && (
        <Alert
          type="warning"
          showIcon
          title={
            formatMessage({ id: 'draft.reviewError' }) +
            ' · ' +
            (decisionReasons[draft.review_error] ?? draft.review_error)
          }
          description={canTakeOver ? formatMessage({ id: 'draft.manualHint' }) : undefined}
          action={
            canTakeOver &&
            !refreshError && (
              <Button disabled={Boolean(busy)} onClick={() => setManual(!manual)}>
                {manual
                  ? formatMessage({ id: 'draft.hideManual' })
                  : formatMessage({ id: 'draft.manual' })}
              </Button>
            )
          }
        />
      )}
      {staleGroup && (
        <Alert type="warning" showIcon title={formatMessage({ id: 'draft.changedSource' })} />
      )}
      {canReview && staleGroup && (
        <Popconfirm
          title={formatMessage({ id: 'draft.conflictConfirm' })}
          onConfirm={() => void act('reject')}
        >
          <Button danger loading={busy === 'reject'}>
            {formatMessage({ id: 'draft.rejectConflict' })}
          </Button>
        </Popconfirm>
      )}
      {canReview && !staleGroup && (
        <Card variant="borderless" size="small">
          <Flex gap="middle" align="center" wrap>
            <div style={{ flex: '1 1 20rem', minWidth: 0 }}>
              <Input.TextArea
                ref={reasonInput}
                aria-label={formatMessage({ id: 'draft.reason' })}
                placeholder={formatMessage({ id: 'draft.reasonOptional' })}
                value={reason}
                rows={2}
                maxLength={4096}
                status={reasonError ? 'error' : undefined}
                disabled={Boolean(busy)}
                onChange={(event) => {
                  setReason(event.target.value)
                  setReasonError(undefined)
                }}
              />
              {reasonError && (
                <Typography.Text type="danger" role="alert">
                  {reasonError}
                </Typography.Text>
              )}
            </div>
            <Flex gap="small" align="center" wrap>
              {queued && (
                <Button
                  loading={busy === 'requeue'}
                  disabled={Boolean(busy)}
                  onClick={() => void act('requeue')}
                >
                  {formatMessage({ id: 'draft.requeue' })}
                </Button>
              )}
              <Button
                danger
                loading={busy === 'reject'}
                disabled={Boolean(busy)}
                onClick={() => void act('reject')}
              >
                {formatMessage({ id: 'draft.reject' })}
              </Button>
              {confirmTitle && !staleGroup ? (
                <Popconfirm
                  placement="topRight"
                  styles={{
                    root: { maxWidth: 'min(26rem, calc(100vw - 2rem))', overflowWrap: 'anywhere' }
                  }}
                  title={confirmTitle}
                  okText={formatMessage({ id: 'draft.confirmPublish' })}
                  destroyOnHidden
                  onConfirm={() => void act('approve')}
                >
                  {approveButton}
                </Popconfirm>
              ) : (
                approveButton
              )}
            </Flex>
          </Flex>
        </Card>
      )}
      {tab === 'content' && (
        <>
          <Card variant="borderless" classNames={{ body: 'app-stack' }}>
            {draft.op === 'organize' && draft.organize ? (
              <OrganizeComparison
                organize={draft.organize}
                title={title}
                targetId={draft.target_page_id}
              />
            ) : merging && (isOpen(draft) || overruleCandidate) ? (
              <ConsolidateComparison draft={draft} />
            ) : draft.target_page_id && isOpen(draft) && draft.op !== 'create' ? (
              <DraftComparison draft={draft} id={draft.target_page_id} />
            ) : draft.proposed.body ? (
              <Markdown body={draft.proposed.body} title={title} />
            ) : (
              <Typography.Text type="secondary">
                {formatMessage({ id: 'draft.noBody' })}
              </Typography.Text>
            )}
          </Card>
          {revision && (
            <Card
              variant="borderless"
              size="small"
              title={
                <h3 className="app-section-title">
                  {formatMessage({ id: 'draft.reviseComparison' })}
                </h3>
              }
            >
              <Descriptions
                size="small"
                column={{ xs: 1, sm: 2 }}
                items={[
                  {
                    key: 'destination',
                    label: formatMessage({ id: 'draft.reviseTarget' }),
                    children: formatSpace(revision.target_space, formatMessage)
                  }
                ]}
              />
              <DiffView before={draft.proposed.body ?? ''} after={revision.body} />
            </Card>
          )}
        </>
      )}
      {tab === 'review' && (
        <>
          {conversation.error && (
            <QueryError error={conversation.error} retry={() => void conversation.refetch()} />
          )}
          {conversation.isPending && !conversation.error ? (
            <Card variant="borderless">
              <Skeleton active />
            </Card>
          ) : conversation.data ? (
            <ConversationReplay
              query={replay}
              runs={replay.data ? replayRuns(replay.data) : []}
              showDecision={Boolean(
                decision &&
                  (followup ||
                    decision.reviewer_type !== 'ai' ||
                    draft.op === 'delete' ||
                    decision.duplicate_of ||
                    decision.conflicts_with?.length)
              )}
              fallback={decisionCard}
              retryAt={draft.review_retry_at}
            />
          ) : (
            decisionCard
          )}
        </>
      )}
      {tab === 'evidence' && (
        <Card variant="borderless" title={formatMessage({ id: 'draft.evidence' })}>
          {draft.evidence.length ? (
            <Flex component="ul" vertical gap="middle" className="app-draft-evidence">
              {draft.evidence.map(({ locator, snippet, observed_at }, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Immutable evidence can contain duplicate values.
                <li key={`${locator}:${index}`}>
                  <Descriptions
                    size="small"
                    column={1}
                    items={[
                      {
                        key: 'locator',
                        label: formatMessage({ id: 'draft.evidenceLocation' }),
                        children: locator
                      },
                      ...(observed_at
                        ? [
                            {
                              key: 'observed-at',
                              label: formatMessage({ id: 'draft.evidenceObservedAt' }),
                              children: observed_at
                            }
                          ]
                        : [])
                    ]}
                  />
                  {snippet && <blockquote className="app-pre">{snippet}</blockquote>}
                </li>
              ))}
            </Flex>
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={formatMessage({ id: 'common.empty' })}
            />
          )}
        </Card>
      )}
    </ConsolePage>
  )
}

const DraftDetailRoute: React.FC = () => {
  const { id } = useParams<{ id: string }>()
  return id ? <DraftDetail id={id} key={id} /> : null
}

export default DraftDetailRoute

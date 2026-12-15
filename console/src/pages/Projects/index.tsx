import { PlusOutlined } from '@ant-design/icons'
import { ModalForm, ProFormText, ProTable } from '@ant-design/pro-components'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useIntl } from '@umijs/max'
import { App, Button } from 'antd'
import { useState } from 'react'
import { useProjects } from '@/api/catalog'
import { post } from '@/api/client'
import type { Project } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import QueryError from '@/components/QueryError'
import { dialogWidth } from '@/theme'

type Action = { path: string; body: object }

const Projects: React.FC = () => {
  const { formatMessage } = useIntl()
  const client = useQueryClient()
  const { message } = App.useApp()
  const projects = useProjects()
  const [editing, setEditing] = useState<Project | null>()
  const save = useMutation({
    mutationFn: ({ path, body }: Action) => post(path, body),
    onSuccess: async () => {
      void message.success(formatMessage({ id: 'common.saved' }))
      await Promise.all(
        ['projects', 'memory', 'page', 'drafts'].map((key) =>
          client.invalidateQueries({ queryKey: [key] })
        )
      )
    }
  })

  async function saveForm(action: Action) {
    try {
      await save.mutateAsync(action)
      return true
    } catch {
      return false
    }
  }

  function edit(project: Project | null) {
    save.reset()
    setEditing(project)
  }

  return (
    <ConsolePage title={formatMessage({ id: 'menu.settings.projects' })}>
      {save.error && editing === undefined && <QueryError error={save.error} />}
      {projects.error && (
        <QueryError error={projects.error} retry={() => void projects.refetch()} />
      )}
      <ProTable<Project>
        rowKey="id"
        search={false}
        tableLayout="fixed"
        loading={projects.isFetching}
        locale={projects.error ? { emptyText: false } : undefined}
        dataSource={projects.data}
        options={{ reload: () => void projects.refetch(), density: false, setting: false }}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        toolBarRender={() => [
          <Button
            key="create"
            type="primary"
            icon={<PlusOutlined aria-hidden="true" />}
            onClick={() => edit(null)}
          >
            {formatMessage({ id: 'project.create' })}
          </Button>
        ]}
        columns={[
          {
            dataIndex: 'name',
            title: formatMessage({ id: 'project.name' }),
            render: (_, item) => (
              <Link
                className="wrap-anywhere"
                to={`/memory?project=${encodeURIComponent(item.id)}`}
                aria-label={formatMessage({ id: 'project.memory' }, { name: item.name })}
              >
                {item.name}
              </Link>
            )
          },
          {
            key: 'edit',
            width: 104,
            title: formatMessage({ id: 'common.actions' }),
            valueType: 'option',
            render: (_, item) => [
              <Button
                key="rename"
                type="link"
                aria-label={formatMessage({ id: 'project.renameFor' }, { name: item.name })}
                onClick={() => edit(item)}
              >
                {formatMessage({ id: 'project.rename' })}
              </Button>
            ]
          }
        ]}
      />
      <ModalForm<{ name: string }>
        key={editing?.id ?? 'new-project'}
        width={dialogWidth.form}
        name="save_project"
        open={editing !== undefined}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined)
        }}
        title={
          editing
            ? formatMessage({ id: 'project.rename' })
            : formatMessage({ id: 'project.create' })
        }
        initialValues={{ name: editing?.name ?? '' }}
        modalProps={{ destroyOnHidden: true }}
        submitter={{ searchConfig: { submitText: formatMessage({ id: 'common.save' }) } }}
        onFinish={(body) =>
          saveForm(
            editing
              ? { path: '/project/rename', body: { id: editing.id, ...body } }
              : { path: '/project/create', body }
          )
        }
      >
        {editing !== undefined && save.error && <QueryError error={save.error} />}
        <ProFormText
          label={formatMessage({ id: 'project.name' })}
          name="name"
          rules={[
            { required: true, whitespace: true, message: formatMessage({ id: 'project.required' }) }
          ]}
          fieldProps={{ maxLength: 255, showCount: true }}
        />
      </ModalForm>
    </ConsolePage>
  )
}

export default Projects

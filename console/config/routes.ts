export default [
  { path: '/login', component: './Login', layout: false },
  { path: '/', redirect: '/memory', keepQuery: true },
  {
    path: '/chat',
    name: 'chat',
    icon: 'message',
    component: './Chat',
    routes: [{ path: '/chat/:id', hideInMenu: true }]
  },
  {
    key: 'memory',
    name: 'memory',
    icon: 'book',
    routes: [
      { path: '/memory', name: 'library', component: './Memory' },
      { path: '/drafts', name: 'drafts', component: './Drafts' },
      { path: '/drafts/:id', name: 'draft', hideInMenu: true, component: './Drafts/DraftDetail' },
      { path: '/tasks', name: 'organize', component: './Tasks' },
      // Not under /memory: the menu highlights every prefix match.
      { path: '/stats', name: 'stats', component: './MemoryStats' },
      { path: '/memory/:id', name: 'page', hideInMenu: true, component: './PageDetail' }
    ]
  },
  { path: '/board', name: 'board', icon: 'dashboard', component: './Board' },
  { path: '/agents', name: 'agents', icon: 'robot', component: './Agents' },
  {
    path: '/agents/:id',
    name: 'agent',
    hideInMenu: true,
    component: './Agents/BuiltinDetail'
  },
  {
    path: '/agents/conversations/:id',
    name: 'conversation',
    hideInMenu: true,
    component: './Agents/Replay'
  },
  {
    key: 'observe',
    name: 'observe',
    icon: 'lineChart',
    routes: [
      { path: '/observe/workers', name: 'workers', component: './Observe/Workers' },
      { path: '/observe/models', name: 'models', component: './Observe/Models' },
      { path: '/observe/logs', name: 'logs', component: './Observe/Logs' }
    ]
  },
  {
    path: '/settings',
    name: 'settings',
    icon: 'setting',
    routes: [
      { path: '/settings/account', name: 'account', component: './Account' },
      { path: '/settings/projects', name: 'projects', component: './Projects' },
      { path: '/settings/providers', name: 'providers', component: './ModelProviders' }
    ]
  },
  { path: '*', component: './NotFound' }
]

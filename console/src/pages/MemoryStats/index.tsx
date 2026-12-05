import { useIntl } from '@umijs/max'
import Dashboard from '@/pages/Observe/Dashboard'
import MemoryHealth from './MemoryHealth'
import RetrievalSection from './RetrievalSection'
import ZeroHitQueries from './ZeroHitQueries'

// Business statistics for the memory library live with the memory section, not under Observe.
const MemoryStats: React.FC = () => {
  const { formatMessage } = useIntl()
  return (
    <Dashboard
      title={formatMessage({ id: 'menu.memory.stats' })}
      sections={['health', 'retrieval']}
      defaultPreset="30d"
      logs="stream=access"
    >
      {({ health, retrieval }) => (
        <>
          {health && <MemoryHealth health={health} />}
          {retrieval && <RetrievalSection retrieval={retrieval} />}
          {retrieval && <ZeroHitQueries retrieval={retrieval} />}
        </>
      )}
    </Dashboard>
  )
}

export default MemoryStats

import { PageContainer, type PageContainerProps } from '@ant-design/pro-components'

const ConsolePage: React.FC<PageContainerProps> = ({ children, ...props }) => (
  <PageContainer {...props}>
    <div className="app-stack">{children}</div>
  </PageContainer>
)

export default ConsolePage

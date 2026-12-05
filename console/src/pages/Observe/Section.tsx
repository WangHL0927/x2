import { Card, Flex, Grid } from 'antd'

const Section: React.FC<React.PropsWithChildren<{ title: string; extra?: React.ReactNode }>> = ({
  title,
  extra,
  children
}) => {
  const { md } = Grid.useBreakpoint()
  const compact = extra && md === false
  const heading = <h2 className="app-section-title">{title}</h2>

  return (
    <Card
      variant="borderless"
      title={
        compact ? (
          <Flex className="app-section-compact-header" vertical gap="small">
            {heading}
            {extra}
          </Flex>
        ) : (
          heading
        )
      }
      extra={compact ? undefined : extra}
    >
      <Flex vertical gap="middle">
        {children}
      </Flex>
    </Card>
  )
}

export default Section

@description('Name of the Azure Container Registry')
param containerRegistryName string

@description('Location for the registry')
param location string

@description('Tags to apply')
param tags object = {}

@description('Principal ID of the developer/CI identity that pushes the image (AcrPush). Empty to skip.')
param pushPrincipalId string = ''

@description('Principal type for the push role assignment')
@allowed([ 'User', 'Group', 'ServicePrincipal' ])
param pushPrincipalType string = 'User'

@description('Principal ID of the runtime identity that pulls the image (AcrPull), e.g. the Foundry project identity.')
param pullPrincipalId string

@description('Built-in role definition ID for "AcrPush"')
var acrPushRoleId = '8311e382-0749-4cb8-b61a-304f252e45ec'

@description('Built-in role definition ID for "AcrPull"')
var acrPullRoleId = '7f951dda-4ed3-4680-a7ca-43fe172d538d'

resource containerRegistry 'Microsoft.ContainerRegistry/registries@2023-11-01-preview' = {
  name: containerRegistryName
  location: location
  tags: tags
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: false
  }
}

resource acrPushRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(pushPrincipalId)) {
  scope: containerRegistry
  name: guid(containerRegistry.id, pushPrincipalId, acrPushRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPushRoleId)
    principalId: pushPrincipalId
    principalType: pushPrincipalType
  }
}

resource acrPullRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: containerRegistry
  name: guid(containerRegistry.id, pullPrincipalId, acrPullRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPullRoleId)
    principalId: pullPrincipalId
    principalType: 'ServicePrincipal'
  }
}

output loginServer string = containerRegistry.properties.loginServer
output name string = containerRegistry.name

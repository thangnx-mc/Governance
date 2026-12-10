using System.Text.Json;
using System.Text.Json.Serialization;

namespace Governance.Client;

public sealed class GovernanceApiException : Exception
{
    public int StatusCode { get; }
    public string? ErrorCode { get; }

    public GovernanceApiException(int statusCode, string message, string? errorCode = null)
        : base(message)
    {
        StatusCode = statusCode;
        ErrorCode = errorCode;
    }
}

public sealed class OverviewResponse
{
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("brokerTarget")] public string? BrokerTarget { get; set; }
    [JsonPropertyName("brokerLayers")] public BrokerLayersInfo? BrokerLayers { get; set; }
    [JsonPropertyName("brokerHealth")] public BrokerHealthInfo? BrokerHealth { get; set; }
    [JsonPropertyName("warnings")] public List<string> Warnings { get; set; } = new();
    [JsonPropertyName("missingInterfaces")] public List<string> MissingInterfaces { get; set; } = new();
    [JsonPropertyName("lastSuccessfulCommunicationAt")] public string? LastSuccessfulCommunicationAt { get; set; }
    [JsonPropertyName("lastErrorAt")] public string? LastErrorAt { get; set; }
    [JsonPropertyName("lastError")] public string? LastError { get; set; }
}

public sealed class BrokerLayersInfo
{
    [JsonPropertyName("processAlive")] public string? ProcessAlive { get; set; }
    [JsonPropertyName("serviceResponding")] public bool ServiceResponding { get; set; }
    [JsonPropertyName("protocolHandshake")] public bool ProtocolHandshake { get; set; }
    [JsonPropertyName("requestSucceeded")] public bool RequestSucceeded { get; set; }
}

public sealed class BrokerHealthInfo
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("paused")] public bool Paused { get; set; }
    [JsonPropertyName("taskCount")] public int TaskCount { get; set; }
    [JsonPropertyName("latencyMs")] public long LatencyMs { get; set; }
}

public sealed class ComponentsResponse
{
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("manualStopFlags")] public ManualStopFlagsInfo? ManualStopFlags { get; set; }
    [JsonPropertyName("autostartInFlight")] public bool AutostartInFlight { get; set; }
    [JsonPropertyName("policies")] public PoliciesMap? Policies { get; set; }
    [JsonPropertyName("components")] public ComponentsMap? Components { get; set; }
}

public sealed class PoliciesMap
{
    [JsonPropertyName("pet")] public PetPolicyInfo? Pet { get; set; }
    [JsonPropertyName("extension")] public ExtensionPolicyInfo? Extension { get; set; }
}

public sealed class ManualStopFlagsInfo
{
    [JsonPropertyName("broker")] public bool Broker { get; set; }
    [JsonPropertyName("mcp")] public bool Mcp { get; set; }
    [JsonPropertyName("extension")] public bool Extension { get; set; }
}

public sealed class ComponentsMap
{
    [JsonPropertyName("broker")] public BrokerComponentInfo? Broker { get; set; }
    [JsonPropertyName("mcp")] public McpComponentInfo? Mcp { get; set; }
    [JsonPropertyName("extension")] public ExtensionComponentInfo? Extension { get; set; }
}

public sealed class ComponentCapabilities
{
    [JsonPropertyName("canStart")] public bool CanStart { get; set; }
    [JsonPropertyName("canStop")] public bool CanStop { get; set; }
    [JsonPropertyName("canRestart")] public bool CanRestart { get; set; }
}

public sealed class LastOpInfo
{
    [JsonPropertyName("action")] public string? Action { get; set; }
    [JsonPropertyName("status")] public string? Status { get; set; }
    [JsonPropertyName("detail")] public string? Detail { get; set; }
    [JsonPropertyName("timestamp")] public string? Timestamp { get; set; }
}

public sealed class LastErrorInfo
{
    [JsonPropertyName("code")] public string? Code { get; set; }
    [JsonPropertyName("message")] public string? Message { get; set; }
    [JsonPropertyName("recovery")] public string? Recovery { get; set; }
    [JsonPropertyName("timestamp")] public string? Timestamp { get; set; }
}

public sealed class BrokerComponentInfo
{
    [JsonPropertyName("state")] public string? State { get; set; }
    [JsonPropertyName("ownership")] public string? Ownership { get; set; }
    [JsonPropertyName("manuallyStoppedInSession")] public bool ManuallyStoppedInSession { get; set; }
    [JsonPropertyName("healthVerified")] public bool HealthVerified { get; set; }
    [JsonPropertyName("pid")] public int? Pid { get; set; }
    [JsonPropertyName("port")] public int? Port { get; set; }
    [JsonPropertyName("credentialsOk")] public bool CredentialsOk { get; set; }
    [JsonPropertyName("lastOperation")] public LastOpInfo? LastOperation { get; set; }
    [JsonPropertyName("lastError")] public LastErrorInfo? LastError { get; set; }
    [JsonPropertyName("recoveryGuidance")] public string? RecoveryGuidance { get; set; }
    [JsonPropertyName("capabilities")] public ComponentCapabilities? Capabilities { get; set; }
}

public sealed class McpDetailsInfo
{
    [JsonPropertyName("protocolVersion")] public string? ProtocolVersion { get; set; }
    [JsonPropertyName("serverName")] public string? ServerName { get; set; }
    [JsonPropertyName("toolCount")] public int ToolCount { get; set; }
    [JsonPropertyName("brokerTaskStateOk")] public bool BrokerTaskStateOk { get; set; }
}

public sealed class McpComponentInfo
{
    [JsonPropertyName("state")] public string? State { get; set; }
    [JsonPropertyName("ownership")] public string? Ownership { get; set; }
    [JsonPropertyName("monitoringPaused")] public bool MonitoringPaused { get; set; }
    [JsonPropertyName("healthVerified")] public bool HealthVerified { get; set; }
    [JsonPropertyName("externalClientConnected")] public bool? ExternalClientConnected { get; set; }
    [JsonPropertyName("lastProbedAt")] public string? LastProbedAt { get; set; }
    [JsonPropertyName("lastError")] public LastErrorInfo? LastError { get; set; }
    [JsonPropertyName("details")] public McpDetailsInfo? Details { get; set; }
}

public sealed class ExtensionComponentInfo
{
    [JsonPropertyName("state")] public string? State { get; set; }
    [JsonPropertyName("ownership")] public string? Ownership { get; set; }
    [JsonPropertyName("monitoringPaused")] public bool MonitoringPaused { get; set; }
    [JsonPropertyName("healthVerified")] public bool HealthVerified { get; set; }
    [JsonPropertyName("extensionConnected")] public bool? ExtensionConnected { get; set; }
    [JsonPropertyName("petEnabled")] public bool? PetEnabled { get; set; }
    [JsonPropertyName("petPolicyAuthoritative")] public bool PetPolicyAuthoritative { get; set; }
    [JsonPropertyName("petPolicyUpdatedAt")] public string? PetPolicyUpdatedAt { get; set; }
    [JsonPropertyName("browserExtensionEnabled")] public bool? BrowserExtensionEnabled { get; set; }
    [JsonPropertyName("extensionPolicyAuthoritative")] public bool ExtensionPolicyAuthoritative { get; set; }
    [JsonPropertyName("extensionPolicyUpdatedAt")] public string? ExtensionPolicyUpdatedAt { get; set; }
    [JsonPropertyName("lastProbedAt")] public string? LastProbedAt { get; set; }
    [JsonPropertyName("lastError")] public LastErrorInfo? LastError { get; set; }
}

public sealed class BrokerStatusResponse
{
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("state")] public string? State { get; set; }
    [JsonPropertyName("ownership")] public string? Ownership { get; set; }
    [JsonPropertyName("port")] public int Port { get; set; }
    [JsonPropertyName("host")] public string? Host { get; set; }
    [JsonPropertyName("pid")] public int? Pid { get; set; }
    [JsonPropertyName("credentialsOk")] public bool CredentialsOk { get; set; }
    [JsonPropertyName("health")] public BrokerHealthInfo? Health { get; set; }
    [JsonPropertyName("lastOperation")] public LastOpInfo? LastOperation { get; set; }
    [JsonPropertyName("lastError")] public LastErrorInfo? LastError { get; set; }
    [JsonPropertyName("recoveryGuidance")] public string? RecoveryGuidance { get; set; }
}

public sealed class EdgeNativeMessagingResponse
{
    [JsonPropertyName("status")] public string? Status { get; set; }
    [JsonPropertyName("registryKey")] public string? RegistryKey { get; set; }
    [JsonPropertyName("registryStatus")] public string? RegistryStatus { get; set; }
    [JsonPropertyName("manifestExists")] public bool ManifestExists { get; set; }
    [JsonPropertyName("launcherExists")] public bool LauncherExists { get; set; }
    [JsonPropertyName("extensionIdConsistent")] public bool? ExtensionIdConsistent { get; set; }
    [JsonPropertyName("allowedExtensionIds")] public List<string> AllowedExtensionIds { get; set; } = new();
    [JsonPropertyName("detail")] public string? Detail { get; set; }
}

public sealed class CredentialRoleInfo
{
    [JsonPropertyName("role")] public string? Role { get; set; }
    [JsonPropertyName("status")] public string? Status { get; set; }
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("keyId")] public string? KeyId { get; set; }
    [JsonPropertyName("createdAt")] public string? CreatedAt { get; set; }
    [JsonPropertyName("aclOk")] public bool AclOk { get; set; }
    [JsonPropertyName("recovery")] public string? Recovery { get; set; }
}

public sealed class CredentialsStatusResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("credentialDir")] public string? CredentialDir { get; set; }
    [JsonPropertyName("roles")] public Dictionary<string, CredentialRoleInfo> Roles { get; set; } = new();
}

public sealed class ConnectionRecord
{
    [JsonPropertyName("component")] public string? Component { get; set; }
    [JsonPropertyName("transport")] public string? Transport { get; set; }
    [JsonPropertyName("endpointIdentity")] public string? EndpointIdentity { get; set; }
    [JsonPropertyName("verifiedState")] public string? VerifiedState { get; set; }
}

public sealed class ConnectionsResponse
{
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("connections")] public List<ConnectionRecord> Connections { get; set; } = new();
}

public sealed class PetPolicyInfo
{
    [JsonPropertyName("petEnabled")] public bool? PetEnabled { get; set; }
    [JsonPropertyName("updatedAt")] public string? UpdatedAt { get; set; }
    [JsonPropertyName("authoritative")] public bool Authoritative { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}

public sealed class PetStatusResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("policy")] public PetPolicyInfo? Policy { get; set; }
    [JsonPropertyName("credential")] public CredentialRoleInfo? Credential { get; set; }
    [JsonPropertyName("extensionConnected")] public bool? ExtensionConnected { get; set; }
}

public sealed class ExtensionPolicyInfo
{
    [JsonPropertyName("browserExtensionEnabled")] public bool? BrowserExtensionEnabled { get; set; }
    [JsonPropertyName("updatedAt")] public string? UpdatedAt { get; set; }
    [JsonPropertyName("authoritative")] public bool Authoritative { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}

public sealed class BrowserIntegrationInfo
{
    [JsonPropertyName("browserId")] public string? BrowserId { get; set; }
    [JsonPropertyName("displayName")] public string? DisplayName { get; set; }
    [JsonPropertyName("family")] public string? Family { get; set; }
    [JsonPropertyName("installed")] public bool Installed { get; set; }
    [JsonPropertyName("registrationStatus")] public string? RegistrationStatus { get; set; }
    [JsonPropertyName("pairingState")] public string? PairingState { get; set; }
    [JsonPropertyName("paired")] public bool Paired { get; set; }
    [JsonPropertyName("connected")] public bool Connected { get; set; }
    [JsonPropertyName("integrationEnabled")] public bool? IntegrationEnabled { get; set; }
    [JsonPropertyName("pairedAt")] public string? PairedAt { get; set; }
    [JsonPropertyName("lastConnectedAt")] public string? LastConnectedAt { get; set; }
    [JsonPropertyName("challengeExpiresAt")] public string? ChallengeExpiresAt { get; set; }
    [JsonPropertyName("installGuidance")] public string? InstallGuidance { get; set; }
    [JsonPropertyName("recoveryAction")] public string? RecoveryAction { get; set; }
    [JsonPropertyName("recoveryGuidance")] public string? RecoveryGuidance { get; set; }
}

public sealed class BrowserExtensionsStatusResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("policy")] public ExtensionPolicyInfo? Policy { get; set; }
    [JsonPropertyName("credential")] public CredentialRoleInfo? Credential { get; set; }
    [JsonPropertyName("nativeMessaging")] public EdgeNativeMessagingResponse? NativeMessaging { get; set; }
    [JsonPropertyName("extension")] public ExtensionComponentInfo? Extension { get; set; }
    [JsonPropertyName("extensionConnected")] public bool? ExtensionConnected { get; set; }
    [JsonPropertyName("browsers")] public List<BrowserIntegrationInfo> Browsers { get; set; } = new();
}

public sealed class TaskRecord
{
    [JsonPropertyName("id")] public string? Id { get; set; }
    [JsonPropertyName("executionGen")] public int? ExecutionGen { get; set; }
    [JsonPropertyName("state")] public string? State { get; set; }
    [JsonPropertyName("summary")] public string? Summary { get; set; }
    [JsonPropertyName("resultSummary")] public string? ResultSummary { get; set; }
    [JsonPropertyName("createdAt")] public string? CreatedAt { get; set; }
    [JsonPropertyName("updatedAt")] public string? UpdatedAt { get; set; }
}

public sealed class TasksResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("tasks")] public List<TaskRecord> Tasks { get; set; } = new();
}

public sealed class EventRecord
{
    [JsonPropertyName("seq")] public long? Seq { get; set; }
    [JsonPropertyName("timestamp")] public string? Timestamp { get; set; }
    [JsonPropertyName("eventType")] public string? EventType { get; set; }
    [JsonPropertyName("correlationId")] public string? CorrelationId { get; set; }
    [JsonPropertyName("outcome")] public string? Outcome { get; set; }
    [JsonPropertyName("summary")] public string? Summary { get; set; }
}

public sealed class EventsResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("checkedAt")] public string? CheckedAt { get; set; }
    [JsonPropertyName("recoveredFromCursorExpired")] public bool RecoveredFromCursorExpired { get; set; }
    [JsonPropertyName("recoveredSinceSeq")] public long? RecoveredSinceSeq { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("events")] public List<EventRecord> Events { get; set; } = new();
}

public sealed class DiagnosticCheckRecord
{
    [JsonPropertyName("id")] public string? Id { get; set; }
    [JsonPropertyName("name")] public string? Name { get; set; }
    [JsonPropertyName("status")] public string? Status { get; set; }
    [JsonPropertyName("latencyMs")] public long? LatencyMs { get; set; }
    [JsonPropertyName("detail")] public string? Detail { get; set; }
}

public sealed class DiagnosticsRunResponse
{
    [JsonPropertyName("executedAt")] public string? ExecutedAt { get; set; }
    [JsonPropertyName("checks")] public List<DiagnosticCheckRecord> Checks { get; set; } = new();
}

public sealed class ActionResultResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("code")] public string? Code { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("message")] public string? Message { get; set; }
    [JsonPropertyName("quitting")] public bool Quitting { get; set; }
    [JsonPropertyName("brokerStopped")] public bool BrokerStopped { get; set; }
}

public sealed class CompanionSummaryResponse
{
    [JsonPropertyName("generatedAt")] public string? GeneratedAt { get; set; }
    [JsonPropertyName("broker")] public CompanionBrokerInfo? Broker { get; set; }
    [JsonPropertyName("counts")] public CompanionCountsInfo? Counts { get; set; }
    [JsonPropertyName("tasks")] public List<CompanionTaskItem> Tasks { get; set; } = new();
    [JsonPropertyName("warnings")] public List<string> Warnings { get; set; } = new();
}

public sealed class CompanionBrokerInfo
{
    [JsonPropertyName("state")] public string? State { get; set; }
    [JsonPropertyName("healthy")] public bool Healthy { get; set; }
    [JsonPropertyName("paused")] public bool Paused { get; set; }
    [JsonPropertyName("fault")] public bool Fault { get; set; }
}

public sealed class CompanionCountsInfo
{
    [JsonPropertyName("running")] public int Running { get; set; }
    [JsonPropertyName("needsInput")] public int NeedsInput { get; set; }
    [JsonPropertyName("ready")] public int Ready { get; set; }
    [JsonPropertyName("blocked")] public int Blocked { get; set; }
    [JsonPropertyName("unreadAttention")] public int UnreadAttention { get; set; }
}

public sealed class CompanionTaskItem
{
    [JsonPropertyName("id")] public string? Id { get; set; }
    [JsonPropertyName("title")] public string? Title { get; set; }
    [JsonPropertyName("state")] public string? State { get; set; }
    [JsonPropertyName("companionBucket")] public string? CompanionBucket { get; set; }
    [JsonPropertyName("updatedAt")] public string? UpdatedAt { get; set; }
}

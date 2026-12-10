using System.Collections.Concurrent;
using System.Text.Json;
using A2A;
using Microsoft.Agents.AI;
using Microsoft.Extensions.AI;

internal sealed class EvidenceReviewHandler(AIAgent evidenceAgent, IA2AClient evidenceTransport, AIAgent reviewer) : IAgentHandler
{
    private const string ReceiptExtension = "urn:merocosm:a2a:capability-receipt:1";
    private readonly ConcurrentDictionary<string, string> _activeEvidence = new();

    public async Task ExecuteAsync(RequestContext context, AgentEventQueue events, CancellationToken cancellationToken)
    {
        var task = new TaskUpdater(events, context.TaskId, context.ContextId);
        if (context.IsContinuation || context.UserText is not { Length: > 0 and <= 128 } caseId)
        {
            throw new InvalidOperationException("Submit one case identifier as text.");
        }
        await task.SubmitAsync(cancellationToken: cancellationToken);
        await task.StartWorkAsync(cancellationToken: cancellationToken);
        var session = await evidenceAgent.CreateSessionAsync(cancellationToken);
        var response = await evidenceAgent.RunAsync(caseId, session,
            new AgentRunOptions { AllowBackgroundResponses = true }, cancellationToken);
#pragma warning disable MEAI001 // Qualify Agent Framework's pinned background response API.
        while (response.ContinuationToken is { } token)
        {
            if (response.RawRepresentation is not AgentTask pending)
                throw new InvalidOperationException("The evidence service did not identify its pending task.");
            if (_activeEvidence.TryAdd(context.TaskId, pending.Id))
            {
                await task.StartWorkAsync(new Message
                {
                    MessageId = Guid.NewGuid().ToString("N"),
                    Role = Role.Agent, TaskId = context.TaskId, ContextId = context.ContextId,
                    Parts = [Part.FromData(JsonSerializer.SerializeToElement(new { evidenceTaskId = pending.Id }))],
                }, cancellationToken: cancellationToken);
            }
            else if (_activeEvidence[context.TaskId] != pending.Id)
                throw new InvalidOperationException("The evidence task changed during polling.");
            await Task.Delay(150, cancellationToken);
            response = await evidenceAgent.RunAsync(session, new AgentRunOptions { ContinuationToken = token }, cancellationToken);
        }
#pragma warning restore MEAI001
        if (response.RawRepresentation is not AgentTask { Status.State: TaskState.Completed } completed)
            throw new InvalidOperationException("The evidence service did not complete its task.");
        _activeEvidence.TryRemove(context.TaskId, out _);
        var artifact = completed.Artifacts?.Single() ?? throw new InvalidOperationException("Evidence artifact is required.");
        var evidence = artifact.Parts.Single().Data ?? throw new InvalidOperationException("Evidence must be structured data.");
        if (evidence.GetProperty("caseId").GetString() != caseId)
            throw new InvalidOperationException("Evidence belongs to a different case.");
        if (artifact.Metadata is null || !artifact.Metadata.TryGetValue(ReceiptExtension, out var receipt))
            throw new InvalidOperationException("Evidence receipt is required.");
        var verdict = (await reviewer.RunAsync(evidence.GetRawText(), cancellationToken: cancellationToken)).Text.Trim();
        if (verdict is not ("approve" or "reject"))
            throw new InvalidOperationException("Review must choose approve or reject.");
        var result = JsonSerializer.SerializeToElement(new
        {
            caseId,
            verdict,
            evidenceTaskId = completed.Id,
            evidenceContextId = completed.ContextId,
            evidenceArtifactId = artifact.ArtifactId,
            receipt,
        });
        await task.AddArtifactAsync([Part.FromData(result)], artifactId: "case-review", cancellationToken: cancellationToken);
        await task.CompleteAsync(cancellationToken: cancellationToken);
    }

    public async Task CancelAsync(RequestContext context, AgentEventQueue events, CancellationToken cancellationToken)
    {
        if (_activeEvidence.TryGetValue(context.TaskId, out var evidenceTask))
        {
            try
            {
                await evidenceTransport.CancelTaskAsync(new CancelTaskRequest { Id = evidenceTask }, cancellationToken);
            }
            catch (A2AException error) when (error.ErrorCode == A2AErrorCode.TaskNotCancelable)
            {
                // The evidence task already reached a terminal state.
            }
            _activeEvidence.TryRemove(context.TaskId, out _);
        }
        await new TaskUpdater(events, context.TaskId, context.ContextId).CancelAsync(cancellationToken: cancellationToken);
    }
}

internal sealed class DeterministicReviewClient : IChatClient
{
    public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        using var packet = JsonDocument.Parse(messages.Last(message => message.Role == ChatRole.User).Text);
        var verdict = packet.RootElement.GetProperty("corroborated").GetBoolean() ? "approve" : "reject";
        return Task.FromResult(new ChatResponse(new ChatMessage(ChatRole.Assistant, verdict)));
    }

    public IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages,
        ChatOptions? options = null, CancellationToken cancellationToken = default)
        => throw new NotSupportedException("The qualification provider returns one decision.");

    public object? GetService(Type serviceType, object? serviceKey = null) =>
        serviceKey is null && serviceType.IsInstanceOfType(this) ? this : null;

    public void Dispose() { }
}

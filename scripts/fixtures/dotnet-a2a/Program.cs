using System.ClientModel;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using A2A;
using A2A.AspNetCore;
using Microsoft.Agents.AI;
using OpenAI;
using OpenAI.Chat;

const string reviewer = "evidence-review";
var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseUrls("http://127.0.0.1:0");
builder.Logging.ClearProviders();
builder.Logging.AddConsole(options => options.LogToStandardErrorThreshold = LogLevel.Trace);
builder.Logging.SetMinimumLevel(LogLevel.Warning);

var inbound = Encoding.UTF8.GetBytes("Bearer " + Required("MEROCOSM_DOTNET_PEER_TOKEN"));
var evidenceUri = new Uri(Required("MEROCOSM_DOTNET_EVIDENCE_ENDPOINT"));
if (evidenceUri.Scheme != "http" || evidenceUri.Host != "127.0.0.1" || !string.IsNullOrEmpty(evidenceUri.UserInfo))
    throw new ArgumentException("Use a loopback A2A evidence endpoint for this fixture.");
using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false })
{
    Timeout = TimeSpan.FromSeconds(15),
};
http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", Required("MEROCOSM_DOTNET_EVIDENCE_TOKEN"));
IA2AClient transport = Required("MEROCOSM_DOTNET_EVIDENCE_BINDING") switch
{
    ProtocolBindingNames.JsonRpc => new A2AClient(evidenceUri, http),
    ProtocolBindingNames.HttpJson => new A2AHttpJsonClient(evidenceUri, http),
    _ => throw new ArgumentException("Use a JSON-RPC or HTTP+JSON evidence interface."),
};
using var transportLifetime = (IDisposable)transport;
var evidenceAgent = transport.AsAIAgent();

const string instructions = "Review the JSON evidence packet. Return exactly approve when corroborated is true, and exactly reject when it is false.";
var model = Environment.GetEnvironmentVariable("MEROCOSM_DOTNET_MODEL");
AIAgent reviewAgent = string.IsNullOrEmpty(model)
    ? new ChatClientAgent(new DeterministicReviewClient(), instructions: instructions, name: reviewer)
    : new OpenAIClient(new ApiKeyCredential("local"), new OpenAIClientOptions
        { Endpoint = new Uri(Required("MEROCOSM_DOTNET_MODEL_URL")) })
        .GetChatClient(model).AsAIAgent(instructions: instructions, name: reviewer);

builder.Services.AddKeyedSingleton<AIAgent>(reviewer, reviewAgent);
builder.Services.AddKeyedSingleton<IAgentHandler>(reviewer, new EvidenceReviewHandler(evidenceAgent, transport, reviewAgent));
builder.AddA2AServer(reviewer);

var app = builder.Build();
app.Use(async (context, next) =>
{
    if (context.Request.Path != "/.well-known/agent-card.json" &&
        !CryptographicOperations.FixedTimeEquals(inbound, Encoding.UTF8.GetBytes(context.Request.Headers.Authorization.ToString())))
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return;
    }
    await next(context);
});
app.MapA2AJsonRpc(reviewer, "/rpc");
app.MapA2AHttpJson(reviewer, "/rest");
var card = new AgentCard
{
    Name = "Evidence Review",
    Description = "Review evidence supplied by a separately governed collective.",
    Version = "1.0.0",
    Capabilities = new AgentCapabilities { Streaming = true },
    DefaultInputModes = ["text/plain"],
    DefaultOutputModes = ["application/json"],
    SupportedInterfaces = [],
    Skills = [new A2A.AgentSkill
    {
        Id = reviewer, Name = "Evidence Review", Description = "Review the evidence for a case.",
        Tags = ["review"], InputModes = ["text/plain"], OutputModes = ["application/json"],
    }],
};
app.MapWellKnownAgentCard(card);
await app.StartAsync();
var origin = app.Urls.Single();
card.SupportedInterfaces =
[
    new AgentInterface { Url = origin + "/rpc", ProtocolBinding = ProtocolBindingNames.JsonRpc, ProtocolVersion = "1.0" },
    new AgentInterface { Url = origin + "/rest", ProtocolBinding = ProtocolBindingNames.HttpJson, ProtocolVersion = "1.0" },
];
Console.WriteLine(origin);
await app.WaitForShutdownAsync();

static string Required(string name) => Environment.GetEnvironmentVariable(name)
    ?? throw new InvalidOperationException($"Set {name}.");

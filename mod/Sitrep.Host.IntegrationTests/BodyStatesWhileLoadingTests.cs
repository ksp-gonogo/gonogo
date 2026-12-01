using System.Collections.Generic;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Propagation;
using Sitrep.Propagation;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// <c>trackingStation.bodies.statesAt</c> asked while the game has no bodies
    /// yet, as while it loads: a refusal worth asking again, for either
    /// certification, and no failure counted against the command.
    /// </summary>
    public class BodyStatesWhileLoadingTests
    {
        [Theory]
        [InlineData(PropagationCertification.Unbounded)]
        [InlineData(PropagationCertification.CertifiedOnly)]
        public async Task AnAskBeforeTheBodiesAreLoadedIsRefusedAsWorthAskingAgain(PropagationCertification certification)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: false);
            engine.RegisterBundledUplink(new LoadingGameUplink());
            engine.ResolveCapabilities();
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
                await client.SendAsync(EnvelopeCodec.WriteCommandRequest(new CommandRequest<object?>
                {
                    Type = "command-request",
                    RequestId = "loading",
                    Command = ChannelEngine.BodyStatesAtCommand,
                    Args = new Dictionary<string, object?>
                    {
                        ["bodyIndex"] = 2,
                        ["centreBodyIndex"] = 1,
                        ["uts"] = new List<object?> { 0.0 },
                        ["certification"] = (int)certification,
                    },
                    SentAt = 0.0,
                }));

                var response = await ReceiveTypedAsync<CommandResponse<object?>>(client, TestBudgets.Op);

                var reply = JsonSerializer.SerializeToElement(response.Result);
                Assert.False(reply.GetProperty("solved").GetBoolean());
                Assert.True(reply.GetProperty("stillWorking").GetBoolean(), reply.ToString());
                Assert.Equal("The game has not loaded its bodies yet.", reply.GetProperty("refusal").GetString());
            }
            finally
            {
                engine.Stop();
            }
        }

        private sealed class LoadingGameUplink : ISitrepUplink, IUplinkCapabilityDeclarer
        {
            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "loading-game-test",
                Name = "Loading game",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>(),
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void DeclareCapabilities(Kernel kernel) =>
                PropagationElection.RegisterCapability(kernel, () => new SystemBody[0]);

            public void Register(IUplinkHost host)
            {
            }
        }
    }
}

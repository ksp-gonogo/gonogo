using System;
using System.Collections.Generic;
using System.Text;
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
    /// <c>system.trajectory.fromState</c> through the real socket: points travel
    /// packed to a connection that asked for that, and as JSON to any other.
    /// </summary>
    public class PackedPathReplyEndToEndTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        private const string Ask =
            "{\"type\":\"command-request\",\"requestId\":\"p1\",\"command\":\"system.trajectory.fromState\","
            + "\"label\":\"\",\"topic\":\"\",\"vantage\":\"\",\"seenBootId\":\"\",\"seenEpoch\":0,"
            + "\"args\":{\"seeds\":[{\"bodyIndex\":1,\"mu\":3531600000000,\"ut\":100,\"toUt\":2000,"
            + "\"x\":700000,\"y\":0,\"z\":0,\"vx\":0,\"vy\":2246,\"vz\":0,\"maxPoints\":1024}],"
            + "\"maxPoints\":1024,\"certification\":1},\"sentAt\":0}";

        [Fact]
        public async Task AConnectionThatAsksForPackedRepliesGetsThePointsAsDoubles()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: false);
            engine.RegisterBundledUplink(new BodiesUplink());
            engine.ResolveCapabilities();
            engine.Start();
            try
            {
                await using var plain = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await plain.SendAsync(Ask);
                var json = await ReceiveRawWhereAsync(plain, Timeout, "reply", raw => raw.Contains("\"p1\""));
                Assert.Contains("\"vx\":", json);
                await plain.AssertNoBinaryFrameArrivesAsync(TestBudgets.Quiet);

                await using var packing = await TestClient.ConnectAsync(engine.BoundPort, Timeout, "?packed=1");
                await packing.SendAsync(Ask.Replace("\"p1\"", "\"p2\""));
                var frame = await packing.ReceiveBinaryAsync(Timeout);
                Assert.Equal(BinaryLane.LanePackedReply, frame[1]);
                var length = (frame[2] << 24) | (frame[3] << 16) | (frame[4] << 8) | frame[5];
                var header = Encoding.UTF8.GetString(frame, BinaryLane.PackedReplyPrefixBytes, length);
                Assert.Contains("\"states\":{\"packedStates\":1024}", header);
                var points = frame.Length - BinaryLane.PackedReplyPrefixBytes - length;
                Assert.Equal(1024 * BinaryLane.PackedStateDoubles * sizeof(double), points);
                Assert.True(
                    frame.Length * 2 < Encoding.UTF8.GetByteCount(json),
                    "packed " + frame.Length + " bytes against " + json.Length);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>Gives the engine the stock propagation provider, which answers a state's path with no body listed.</summary>
        private sealed class BodiesUplink : ISitrepUplink, IUplinkCapabilityDeclarer
        {
            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "packed-reply-test",
                Name = "Packed reply",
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

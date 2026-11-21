using System.Text.Json;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    /// <summary>
    /// <c>comms.editorLinks</c> through the real wire codec, and the equality
    /// that lets an unchanged reach keep the instance already published.
    /// </summary>
    public class EditorLinksTests
    {
        private static CommsEditorLinks Links(double? reach = 2.5e9, double? speed = 3e8) => new CommsEditorLinks
        {
            SignalSpeed = speed,
            Nodes = new[] { new CommsEditorLinkNode { Id = "ksc", Name = "Kerbal Space Center", ReachMeters = reach } },
        };

        [Fact]
        public void TheReachToEachStationCrossesTheWire()
        {
            var el = WirePayload.Of(Links(), "comms.editorLinks");

            Assert.Equal(3e8, el.GetProperty("signalSpeed").GetDouble());
            var node = el.GetProperty("nodes")[0];
            Assert.Equal("ksc", node.GetProperty("id").GetString());
            Assert.Equal(2.5e9, node.GetProperty("reachMeters").GetDouble());
        }

        [Fact]
        public void ANodeWithNoStatedRangeSendsNullNotZero()
        {
            var el = WirePayload.Of(Links(null), "comms.editorLinks");

            Assert.Equal(JsonValueKind.Null, el.GetProperty("nodes")[0].GetProperty("reachMeters").ValueKind);
        }

        [Fact]
        public void NoSignalDelaySendsANullSpeedNotZero()
        {
            var el = WirePayload.Of(Links(speed: null), "comms.editorLinks");

            Assert.Equal(JsonValueKind.Null, el.GetProperty("signalSpeed").ValueKind);
            Assert.False(EditorLinkLists.Same(Links(), Links(speed: null)));
        }

        [Fact]
        public void TwoReadsThatSayTheSameThingAreTheSame()
        {
            Assert.True(EditorLinkLists.Same(Links(), Links()));
        }

        [Fact]
        public void AChangedReachOrNoReachIsAChange()
        {
            Assert.False(EditorLinkLists.Same(Links(), Links(1e9)));
            Assert.False(EditorLinkLists.Same(Links(), Links(null)));
        }
    }
}

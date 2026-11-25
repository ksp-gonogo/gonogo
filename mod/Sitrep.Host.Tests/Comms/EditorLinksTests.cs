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

        [Fact]
        public void TheCraftsPowersAndCurvesAreOnTheWireAndAChangeInOneIsAChange()
        {
            var key = new CommsStockCurveKey { Time = 1, Value = 1, InTangent = 0, OutTangent = 0 };
            var a = Links();
            a.RelayCurve = new[] { key };
            var el = WirePayload.Of(a, "comms.editorLinks");

            Assert.Equal(1.0, el.GetProperty("relayCurve")[0].GetProperty("value").GetDouble());
            Assert.Equal(JsonValueKind.Null, el.GetProperty("transmitCurve").ValueKind);

            var b = Links();
            b.RelayCurve = new[] { new CommsStockCurveKey { Time = 1, Value = 0.5 } };
            Assert.False(EditorLinkLists.Same(a, b));
            b.RelayCurve = new[] { key };
            Assert.True(EditorLinkLists.Same(a, b));
        }
    }
}

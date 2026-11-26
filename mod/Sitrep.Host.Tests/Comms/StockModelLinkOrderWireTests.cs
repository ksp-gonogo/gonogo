using System.Linq;
using System.Text.Json;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    /// <summary>What <c>comms.stockModel</c> puts on the wire for a node's link order: the places as given, and an explicit null where the order was not read.</summary>
    public class StockModelLinkOrderWireTests
    {
        [Fact]
        public void AStatedOrderIsOnTheWireWithItsEmptyPlacesAndTheTimeItWasReadAt()
        {
            var model = new CommsStockModel
            {
                Nodes = new[]
                {
                    new CommsStockNode { Id = "vessel:a", LinkOrder = new[] { "ground:KSC", "", "vessel:b" }, FreePlaces = new[] { 1 } },
                },
                LinkOrderUt = 1234.5,
            };
            var el = WirePayload.Of(model, "comms.stockModel");
            var node = el.GetProperty("nodes")[0];

            Assert.Equal(new[] { "ground:KSC", "", "vessel:b" }, node.GetProperty("linkOrder").EnumerateArray().Select(e => e.GetString()));
            Assert.Equal(new[] { 1 }, node.GetProperty("freePlaces").EnumerateArray().Select(e => e.GetInt32()));
            Assert.Equal(1234.5, el.GetProperty("linkOrderUt").GetDouble());
        }

        [Fact]
        public void AnOrderThatWasNotReadIsNullAndNeverAnEmptyList()
        {
            var el = WirePayload.Of(new CommsStockModel { Nodes = new[] { new CommsStockNode { Id = "vessel:a" } } }, "comms.stockModel");
            var node = el.GetProperty("nodes")[0];

            Assert.Equal(JsonValueKind.Null, node.GetProperty("linkOrder").ValueKind);
            Assert.Equal(JsonValueKind.Null, node.GetProperty("freePlaces").ValueKind);
            Assert.Equal(JsonValueKind.Null, el.GetProperty("linkOrderUt").ValueKind);
        }
    }
}

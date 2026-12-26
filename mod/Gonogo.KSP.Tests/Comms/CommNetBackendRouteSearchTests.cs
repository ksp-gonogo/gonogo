using System;
using System.Collections.Generic;
using System.Threading;
using CommNet;
using Gonogo.KSP;
using Sitrep.Contract;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// The route search <see cref="CommNetBackend.RouteBetween"/> runs over the
    /// game's node links: that it ends for any link strength the game can
    /// produce, and that its route is as strong as the game's own.
    ///
    /// <para>No assertion here formats a <see cref="CommNode"/>: a node
    /// enumerates its links, which point back at it, so xUnit's formatter
    /// stack-overflows.</para>
    /// </summary>
    public class CommNetBackendRouteSearchTests
    {
        /// <summary>The smallest double above 1, which the game's range curve returns for craft close together.</summary>
        private const double JustOverOne = 1.0000000000000002;

        private sealed class TestNetwork : CommNetwork
        {
            internal int Rebuilds { get; private set; }

            internal void MarkDirty() => isDirty = true;

            public override void Rebuild()
            {
                isDirty = false;
                Rebuilds++;
            }

            internal CommNode AddNodeAt(double x)
            {
                var node = new CommNode { precisePosition = new Vector3d(x, 0.0, 0.0) };
                node.SetNet(this);
                nodes.Add(node);
                return node;
            }

            internal CommLink Join(CommNode a, CommNode b, double strength) => Join(a, b, strength, strength, strength);

            internal CommLink Join(CommNode a, CommNode b, double ar, double br, double rr)
            {
                var link = new CommLink { a = a, b = b, strengthAR = ar, strengthBR = br, strengthRR = rr };
                a.Add(b, link);
                b.Add(a, link);
                links.Add(link);
                return link;
            }
        }

        /// <summary>
        /// The route, solved on a background thread so that a search which never
        /// ends fails the test instead of hanging it.
        /// </summary>
        private static IReadOnlyList<CommsRouteHop>? Route(CommNode from, CommNode to)
        {
            IReadOnlyList<CommsRouteHop>? hops = null;
            var solve = new Thread(() => hops = new CommNetBackend().RouteBetween(CommsNodeHandle.Of(from), CommsNodeHandle.Of(to)))
            {
                IsBackground = true,
            };
            solve.Start();
            Assert.True(solve.Join(TimeSpan.FromSeconds(1)), "the route search did not return within a second");
            return hops;
        }

        private static CommNode From(CommsRouteHop hop) => hop.FromHandle!.As<CommNode>()!;

        private static CommNode To(CommsRouteHop hop) => hop.ToHandle!.As<CommNode>()!;

        /// <summary>That the hops run unbroken from one end to the other, and the product of their strengths.</summary>
        private static double Strength(IReadOnlyList<CommsRouteHop> hops, CommNode start, CommNode end)
        {
            var at = start;
            var product = 1.0;
            foreach (var hop in hops)
            {
                Assert.True(ReferenceEquals(at, From(hop)), "the hops are not in order");
                at = To(hop);
                product *= From(hop)[at].GetSignalStrength(start);
            }
            Assert.True(ReferenceEquals(at, end), "the route does not reach its end");
            return product;
        }

        [Fact]
        public void ALinkStrongerThanOneDoesNotMakeTheSearchRunForEver()
        {
            var net = new TestNetwork();
            var start = net.AddNodeAt(0.0);
            var a = net.AddNodeAt(1000.0);
            var b = net.AddNodeAt(1001.0);
            net.Join(start, a, 0.5);
            net.Join(start, b, 0.5);
            net.Join(a, b, JustOverOne);

            var hop = Assert.Single(Route(start, a)!);

            Assert.True(ReferenceEquals(start, From(hop)) && ReferenceEquals(a, To(hop)), "not the direct link");
        }

        [Fact]
        public void ARelayedRouteStrongerThanTheDirectLinkIsTaken()
        {
            var net = new TestNetwork();
            var start = net.AddNodeAt(0.0);
            var relay = net.AddNodeAt(1.0);
            var end = net.AddNodeAt(2.0);
            net.Join(start, end, 0.2);
            net.Join(start, relay, 0.9);
            net.Join(relay, end, 0.9);

            var hops = Route(start, end)!;

            Assert.Equal(2, hops.Count);
            Assert.Equal(0.81, Strength(hops, start, end), 12);
        }

        [Fact]
        public void ARouteNoStrongerThanTheDirectLinkDoesNotReplaceIt()
        {
            var net = new TestNetwork();
            var start = net.AddNodeAt(0.0);
            var relay = net.AddNodeAt(1.0);
            var end = net.AddNodeAt(2.0);
            net.Join(start, relay, 1.0);
            net.Join(relay, end, JustOverOne);
            net.Join(start, end, 1.0);

            Assert.Single(Route(start, end)!);
        }

        [Theory]
        [InlineData(0.0)]
        [InlineData(-1.0)]
        [InlineData(double.NaN)]
        public void ALinkWithNoStrengthIsNotRoutedOver(double strength)
        {
            var net = new TestNetwork();
            var start = net.AddNodeAt(0.0);
            var end = net.AddNodeAt(1.0);
            net.Join(start, end, strength);

            Assert.Null(Route(start, end));
        }

        [Fact]
        public void ANetworkMarkedDirtyIsRebuiltBeforeItIsSearched()
        {
            var net = new TestNetwork();
            var start = net.AddNodeAt(0.0);
            var end = net.AddNodeAt(1.0);
            net.Join(start, end, 1.0);
            net.MarkDirty();

            Assert.NotNull(Route(start, end));
            Assert.Equal(1, net.Rebuilds);
        }

        [Fact]
        public void TheSearchLeavesTheGamesNodesAsItFoundThem()
        {
            var net = new TestNetwork();
            var start = net.AddNodeAt(0.0);
            var end = net.AddNodeAt(1.0);
            net.Join(start, end, 1.0);

            Assert.NotNull(Route(start, end));

            Assert.True(end.bestLinkNode == null && end.bestLink == null, "the end node was labelled");
        }

        [Fact]
        public void OnRandomNetworksTheRouteIsAtLeastAsStrongAsTheGames()
        {
            var random = new Random(20260);
            for (var trial = 0; trial < 500; trial++)
            {
                var net = new TestNetwork();
                var nodes = new List<CommNode>();
                var count = random.Next(2, 9);
                for (var i = 0; i < count; i++)
                {
                    nodes.Add(net.AddNodeAt(i * 1000.0));
                }
                for (var i = 0; i < count; i++)
                {
                    for (var j = i + 1; j < count; j++)
                    {
                        if (random.NextDouble() < 0.6)
                        {
                            net.Join(nodes[i], nodes[j], 1.0 - random.NextDouble(), 1.0 - random.NextDouble(), 1.0 - random.NextDouble());
                        }
                    }
                }
                var start = nodes[0];
                var end = nodes[count - 1];

                var stock = new CommPath();
                var stockReaches = net.FindPath(start, stock, end);
                var hops = Route(start, end);

                Assert.Equal(stockReaches, hops != null);
                if (hops == null)
                {
                    continue;
                }
                var stockStrength = 1.0;
                foreach (var link in stock)
                {
                    stockStrength *= link.a[link.b].GetSignalStrength(start);
                }
                var strength = Strength(hops, start, end);
                Assert.True(strength >= stockStrength * (1.0 - 1e-12), $"trial {trial}: {strength} against the game's {stockStrength}");
            }
        }
    }
}

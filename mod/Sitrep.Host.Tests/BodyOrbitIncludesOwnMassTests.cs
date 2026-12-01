using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Propagation;
using Sitrep.Propagation;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// A body's published orbit is restated about both masses only where the
    /// elected provider integrates and states the body's own. Everywhere else it
    /// is what the game said, byte for byte.
    /// </summary>
    [Collection("SystemViewProviderStatics")]
    public class BodyOrbitIncludesOwnMassTests : IDisposable
    {
        private const double SampleUt = 161_619.05;
        private const double KerbinMu = 3.5316000e12;
        private const double MunMu = 6.5138398e10;

        private static readonly OrbitElements Mun =
            OrbitElements.FromKspDegrees(12_000_000.0, 0.02, 6.0, 78.0, 38.0, 1.7, 160_000.0, KerbinMu);

        public BodyOrbitIncludesOwnMassTests() => Clear();

        public void Dispose() => Clear();

        private static void Clear()
        {
            SystemViewProvider.SetBodyHorizonSource(null);
            SystemViewProvider.SetBodyOrbitSource(null);
        }

        [Fact]
        public void AStockInstallsBodiesAreByteForByteWhatTheyWere()
        {
            var untouched = JsonSerializer.Serialize(Build());

            Install(Electing(null));

            Assert.Equal(untouched, JsonSerializer.Serialize(Build()));
            Assert.Null(PropagationElection.BodyOrbitFor(Electing(null), 2, Mun, SampleUt));
        }

        [Fact]
        public void AnAnalyticProviderThatStatesAMassChangesNothing()
        {
            var untouched = JsonSerializer.Serialize(Build());
            var kernel = Electing(new AnalyticWithMass());

            Install(kernel);

            Assert.Equal(untouched, JsonSerializer.Serialize(Build()));
            Assert.Null(PropagationElection.BodyOrbitFor(kernel, 2, Mun, SampleUt));
        }

        [Theory]
        [InlineData(null)]
        [InlineData(0.0)]
        [InlineData(double.NaN)]
        public void AnIntegratingProviderWithNoMassForTheBodyChangesNothing(double? mass)
        {
            var untouched = JsonSerializer.Serialize(Build());
            var kernel = Electing(new IntegratingWithMass(_ => mass));

            Install(kernel);

            Assert.Equal(untouched, JsonSerializer.Serialize(Build()));
            Assert.Null(PropagationElection.BodyOrbitFor(kernel, 2, Mun, SampleUt));
        }

        [Fact]
        public void AProviderThatFaultsOnTheMassLeavesTheOrbitAsTheGameSaidIt()
        {
            var kernel = Electing(new IntegratingWithMass(_ => throw new InvalidOperationException("model unreadable")));

            Assert.Null(PropagationElection.BodyOrbitFor(kernel, 2, Mun, SampleUt));
        }

        [Fact]
        public void TheServersOrbitIsTheOneAboutBothMasses()
        {
            var kernel = Electing(new IntegratingWithMass(index => index == 2 ? MunMu : (double?)null));

            var orbit = PropagationElection.BodyOrbitFor(kernel, 2, Mun, SampleUt);

            Assert.Equal(OwnMassConic.About(Mun, MunMu, SampleUt), orbit);
        }

        [Fact]
        public void ThePublishedOrbitCarriesItsOwnGravitationalParameterAndKeepsItsPlane()
        {
            Install(Electing(new IntegratingWithMass(index => index == 2 ? MunMu : (double?)null)));

            var bodies = BodiesOf(Build());

            var orbit = OrbitOf(bodies[2]);
            Assert.Equal(
                typeof(OrbitEntry).GetProperties()
                    .Select(p => char.ToLowerInvariant(p.Name[0]) + p.Name.Substring(1))
                    .ToHashSet(),
                orbit.Keys.ToHashSet());
            var expected = OwnMassConic.About(Mun, MunMu, SampleUt)!.Value;
            Assert.Equal(KerbinMu + MunMu, (double)orbit["orbitGravParameter"]!);
            Assert.Equal(expected.Sma, (double)orbit["sma"]!);
            Assert.Equal(expected.Ecc, (double)orbit["ecc"]!);
            Assert.Equal(6.0, orbit["inc"]);
            Assert.Equal(78.0, orbit["lan"]);
            Assert.Equal(expected.ArgPe * 180.0 / Math.PI, (double)orbit["argPe"]!, 9);
            Assert.Equal(expected.MeanAnomalyAtEpoch, (double)orbit["meanAnomalyAtEpoch"]!);
            Assert.Equal(SampleUt, orbit["epoch"]);
            /* The parent's own figure and the body's are what they were. */
            Assert.Equal(KerbinMu, bodies[1]["gravParameter"]);
            Assert.Equal(MunMu, bodies[2]["gravParameter"]);
            Assert.False(OrbitOf(bodies[1]).ContainsKey("orbitGravParameter"));
        }

        [Fact]
        public void ABodyWithAnOrbitHalfReadIsPublishedAsItWasRead()
        {
            Install(Electing(new IntegratingWithMass(_ => MunMu)));

            var orbit = OrbitOf(BodiesOf(Build(parentMu: null))[2]);

            Assert.False(orbit.ContainsKey("orbitGravParameter"));
            Assert.Equal(12_000_000.0, orbit["sma"]);
        }

        [Fact]
        public void TheProviderUsedHereKeepsTheSeamsContract()
        {
            BodyOwnGravityConformance.AssertBodyOwnGravityContract(
                new IntegratingWithMass(index => index == 2 ? MunMu : (double?)null), new[] { 0, 1, 2 });
        }

        private static void Install(Kernel kernel) =>
            SystemViewProvider.SetBodyOrbitSource(
                (bodyIndex, orbit, ut) => PropagationElection.BodyOrbitFor(kernel, bodyIndex, orbit, ut));

        private static Kernel Electing(IPropagationProvider? provider)
        {
            var kernel = new Kernel();
            PropagationElection.RegisterCapability(kernel);
            if (provider != null)
            {
                kernel.RegisterProvider(new ProviderRegistration
                {
                    Capability = PropagationElection.CapabilityId,
                    Id = provider.ProviderId,
                    Priority = 100.0,
                    Factory = _ => provider,
                });
            }
            kernel.Resolve(new ResolveOptions { KernelVersion = "1.0.0" });
            return kernel;
        }

        private static object? Build(double? parentMu = KerbinMu) =>
            SystemViewProvider.BuildSystemBodies(new KspSnapshot
            {
                Ut = SampleUt,
                Values = new Dictionary<string, object?>
                {
                    ["bodies"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Kerbol", ["index"] = 0 },
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Kerbin",
                            ["index"] = 1,
                            ["parentIndex"] = 0,
                            ["gravParameter"] = KerbinMu,
                            ["sma"] = 13_599_840_256.0,
                            ["ecc"] = 0.0,
                        },
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Mun",
                            ["index"] = 2,
                            ["parentIndex"] = 1,
                            ["gravParameter"] = MunMu,
                            ["sma"] = 12_000_000.0,
                            ["ecc"] = 0.02,
                            ["inc"] = 6.0,
                            ["lan"] = 78.0,
                            ["argPe"] = 38.0,
                            ["meanAnomalyAtEpoch"] = 1.7,
                            ["epoch"] = 160_000.0,
                            ["mu"] = parentMu,
                        },
                    },
                },
            });

        private static List<IDictionary<string, object?>> BodiesOf(object? payload)
        {
            var wrapper = Assert.IsAssignableFrom<IDictionary<string, object?>>(payload);
            var bodies = new List<IDictionary<string, object?>>();
            foreach (var entry in Assert.IsAssignableFrom<IEnumerable<object?>>(wrapper["bodies"]))
            {
                bodies.Add(Assert.IsAssignableFrom<IDictionary<string, object?>>(entry));
            }
            return bodies;
        }

        private static IDictionary<string, object?> OrbitOf(IDictionary<string, object?> body) =>
            Assert.IsAssignableFrom<IDictionary<string, object?>>(body["orbit"]);

        private class Conics : IPropagationProvider
        {
            public virtual string ProviderId => "conics";

            public StateVector Solve(PropagationTarget target, PropagationFrame frame, double ut) =>
                new StateVector(new Vector3d(0, 0, 0), new Vector3d(0, 0, 0));

            public void SolveMany(
                PropagationTarget target, PropagationFrame frame, IReadOnlyList<double> uts, StateVector[] into)
            {
            }

            public double? CharacteristicCycleSeconds(PropagationTarget target) => null;

            public RadiusExtremes? RadiusExtremesOf(PropagationTarget target) => null;

            public ClosestApproach? SolveClosestApproach(
                PropagationTarget subject, PropagationTarget other, PropagationFrame frame, double fromUt, double toUt) => null;

            public bool CanPropagate(PropagationTarget target, PropagationFrame frame, double fromUt, double toUt) => false;
        }

        private sealed class AnalyticWithMass : Conics, IBodyOwnGravity
        {
            public override string ProviderId => "analytic-with-mass";

            public double? BodyOwnGravParameter(int bodyIndex) => MunMu;
        }

        private sealed class IntegratingWithMass : Conics, IIntegratedTrajectorySource, IBodyOwnGravity
        {
            private readonly Func<int, double?> _mass;

            public IntegratingWithMass(Func<int, double?> mass) => _mass = mass;

            public override string ProviderId => "integrating-with-mass";

            public double? BodyOwnGravParameter(int bodyIndex) => _mass(bodyIndex);
        }
    }
}

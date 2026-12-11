using System;
using Gonogo.KSP;
using Sitrep.Contract;
using Xunit;

namespace Gonogo.KSP.Tests
{
    [Collection(GonogoLogCapture.Name)]
    public class SolarPanelOutputsTests : IDisposable
    {
        private sealed class FixedSource : ISolarPanelOutputSource
        {
            private readonly Func<object, SolarPanelOutput?> _answer;

            public FixedSource(Func<object, SolarPanelOutput?> answer)
            {
                _answer = answer;
            }

            public string ProviderId => "fixed";

            public SolarPanelOutput? OutputOf(object part) => _answer(part);
        }

        public void Dispose()
        {
            SolarPanelOutputs.Install(null);
            GonogoLog.Capture = null;
        }

        [Fact]
        public void WithNoResolverInstalledThePanelsOwnFigureStands()
        {
            SolarPanelOutputs.Install(null);

            var chosen = SolarPanelOutputs.Choose(SolarPanelOutputs.Of(new object()), "ElectricCharge", 0.0, 1.4);

            Assert.Equal("ElectricCharge", chosen.Resource);
            Assert.Equal(0.0, chosen.Rate);
            Assert.Equal(1.4, chosen.Nominal);
        }

        [Fact]
        public void TheStockProviderNeverAnswersSoStockFiguresStand()
        {
            SolarPanelOutputs.Install(() => new StockSolarPanelOutput());

            Assert.Null(SolarPanelOutputs.Of(new object()));
            Assert.Equal(0.35, SolarPanelOutputs.Choose(null, "ElectricCharge", 0.35, 1.4).Rate);
        }

        [Fact]
        public void AnElectedSourceFigureWinsOverThePanelsOwnFlowRate()
        {
            var part = new object();
            SolarPanelOutputs.Install(() => new FixedSource(p =>
                ReferenceEquals(p, part) ? new SolarPanelOutput { Rate = 1.2, Nominal = 1.4 } : null));

            var chosen = SolarPanelOutputs.Choose(SolarPanelOutputs.Of(part), "ElectricCharge", 0.0, 0.0);

            Assert.Equal("ElectricCharge", chosen.Resource);
            Assert.Equal(1.2, chosen.Rate);
            Assert.Equal(1.4, chosen.Nominal);
        }

        [Fact]
        public void APartTheSourceDoesNotKnowKeepsItsOwnFigure()
        {
            SolarPanelOutputs.Install(() => new FixedSource(_ => null));

            var chosen = SolarPanelOutputs.Choose(SolarPanelOutputs.Of(new object()), "ElectricCharge", 0.8, 1.0);

            Assert.Equal(0.8, chosen.Rate);
            Assert.Equal(1.0, chosen.Nominal);
        }

        [Fact]
        public void ASourceReportingAnotherResourceNamesIt()
        {
            SolarPanelOutputs.Install(() => new FixedSource(_ => new SolarPanelOutput { Resource = "Hydrogen", Rate = 0.5 }));

            var chosen = SolarPanelOutputs.Choose(SolarPanelOutputs.Of(new object()), "ElectricCharge", 0.0, null);

            Assert.Equal("Hydrogen", chosen.Resource);
            Assert.Null(chosen.Nominal);
        }

        [Fact]
        public void AThrowingSourceFallsBackToThePanelsOwnFigure()
        {
            var logged = new System.Collections.Generic.List<string>();
            GonogoLog.Capture = (_, text) => logged.Add(text);
            SolarPanelOutputs.Install(() => new FixedSource(_ => throw new InvalidOperationException("boom")));

            Assert.Null(SolarPanelOutputs.Of(new object()));
            Assert.Contains(logged, line => line.Contains("solar panel output source failed"));
        }
    }
}

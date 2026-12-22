using System;
using System.Collections.Generic;
using Gonogo.KSP;
using Sitrep.Contract;
using Xunit;

namespace Gonogo.KSP.Tests
{
    [Collection(GonogoLogCapture.Name)]
    public class EngineThrottleResponsesTests : IDisposable
    {
        private sealed class FixedSource : IEngineThrottleResponseSource
        {
            private readonly Func<object, EngineThrottleResponse?> _answer;

            public FixedSource(Func<object, EngineThrottleResponse?> answer)
            {
                _answer = answer;
            }

            public string ProviderId => "fixed";

            public EngineThrottleResponse? ResponseOf(object engine) => _answer(engine);
        }

        private static KeyValuePair<object, double> Engine(object engine, double thrust) =>
            new KeyValuePair<object, double>(engine, thrust);

        public void Dispose()
        {
            EngineThrottleResponses.Install(null);
            GonogoLog.Capture = null;
        }

        [Fact]
        public void TheStockProviderStatesNothingSoTheListIsNullRatherThanEmpty()
        {
            EngineThrottleResponses.Install(() => new StockEngineThrottleResponse());

            Assert.Null(EngineThrottleResponses.Rows(new[] { Engine(new object(), 60) }, 60));
        }

        [Fact]
        public void OnlyTheEnginesTheSourceKnowsAreListedWithTheirShareOfTheWholeThrust()
        {
            var known = new object();
            EngineThrottleResponses.Install(() => new FixedSource(e =>
                ReferenceEquals(e, known) ? new EngineThrottleResponse { ResponseRate = 0.7, PressureFed = true } : null));

            var rows = EngineThrottleResponses.Rows(new[] { Engine(known, 45), Engine(new object(), 15) }, 60);

            var row = Assert.IsType<Dictionary<string, object?>>(Assert.Single(rows!));
            Assert.Equal(0.75, row["thrustShare"]);
            Assert.Equal(0.7, row["responseRate"]);
            Assert.Equal(true, row["pressureFed"]);
        }

        [Fact]
        public void WithNoThrustThereAreNoShares()
        {
            EngineThrottleResponses.Install(() => new FixedSource(_ => new EngineThrottleResponse()));

            Assert.Null(EngineThrottleResponses.Rows(new[] { Engine(new object(), 0) }, 0));
        }

        [Fact]
        public void AThrowingSourceStatesNothingAndIsLogged()
        {
            var logged = new List<string>();
            GonogoLog.Capture = (_, text) => logged.Add(text);
            EngineThrottleResponses.Install(() => new FixedSource(_ => throw new InvalidOperationException("boom")));

            Assert.Null(EngineThrottleResponses.Rows(new[] { Engine(new object(), 60) }, 60));
            Assert.Contains(logged, line => line.Contains("engine throttle response source failed"));
        }
    }
}

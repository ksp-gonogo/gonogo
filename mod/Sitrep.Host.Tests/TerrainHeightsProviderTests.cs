using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class TerrainHeightsProviderTests
    {
        private static Func<double, double, double>? Kerbin(string name) =>
            name == "Kerbin" ? (latitude, longitude) => latitude * 100 + longitude : (Func<double, double, double>?)null;

        private static TerrainHeightsArgs Ask(string body, params (double Lat, double Lon)[] points)
        {
            var args = new TerrainHeightsArgs { Body = body };
            foreach (var (lat, lon) in points)
            {
                args.Points.Add(new TerrainPoint { Latitude = lat, Longitude = lon });
            }

            return args;
        }

        [Fact]
        public void GivesOneHeightForEachPlaceInTheOrderAsked()
        {
            var result = TerrainHeightsProvider.Handle(Ask("Kerbin", (45, 136), (0, -74)), Kerbin);

            Assert.True(result.Success);
            Assert.Equal(new List<double> { 4636, -74 }, result.Payload!.Heights);
        }

        [Fact]
        public void AnswersNoPlacesWithNoHeights()
        {
            var result = TerrainHeightsProvider.Handle(Ask("Kerbin"), Kerbin);

            Assert.True(result.Success);
            Assert.Empty(result.Payload!.Heights);
        }

        [Fact]
        public void RefusesABodyWithNoGround()
        {
            var result = TerrainHeightsProvider.Handle(Ask("Jool", (0, 0)), Kerbin);

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
        }

        [Fact]
        public void RefusesMorePlacesThanOneCallMayAsk()
        {
            var args = Ask("Kerbin");
            for (var i = 0; i <= TerrainHeightsProvider.MostPoints; i++)
            {
                args.Points.Add(new TerrainPoint());
            }

            var result = TerrainHeightsProvider.Handle(args, Kerbin);

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.Range, result.ErrorCode);
        }

        [Fact]
        public void RefusesRatherThanSendAHeightThatIsNotANumber()
        {
            var result = TerrainHeightsProvider.Handle(Ask("Kerbin", (0, 0)), _ => (a, b) => double.NaN);

            Assert.False(result.Success);
        }
    }
}

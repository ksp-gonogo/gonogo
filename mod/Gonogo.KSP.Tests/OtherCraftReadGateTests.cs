using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The lane feeds walk live vessels, so whether they ask when to is only
    /// visible in the source. The rule they ask is tested in
    /// <c>SystemCaptureTests</c>; this holds both feeds to it, since a feed with a
    /// rule of its own goes quiet at the space centre while the other reports.
    /// </summary>
    public class OtherCraftReadGateTests
    {
        [Theory]
        [InlineData("CraftLaneFeed.cs")]
        [InlineData("CommsLinkLaneFeed.cs")]
        public void ALaneFeedAsksOtherCraftWhetherToReadAndNothingElse(string file)
        {
            var source = ReadSource(file);

            Assert.Single(Regex.Matches(source, @"\bOtherCraft\.CanBeRead\("));
            foreach (var ownRule in new[] { "LoadedSceneIsFlight", "HighLogic.LoadedScene", "FlightGlobals.ready", "ActiveVesselScope.Current", "FlightGlobals.ActiveVessel" })
            {
                Assert.True(!source.Contains(ownRule, StringComparison.Ordinal),
                    file + " reads " + ownRule + " itself. When the other craft can be read, and which one is flown, is OtherCraft.CanBeRead's to say.");
            }
        }

        /// <summary>
        /// The game keeps a destroyed craft in its vessel list while the player looks at
        /// the wreck. Read as one of the others, it would report after its own end.
        /// </summary>
        [Theory]
        [InlineData("CraftLaneFeed.cs")]
        [InlineData("CommsLinkLaneFeed.cs")]
        public void ALaneFeedPassesOverADestroyedCraft(string file)
        {
            Assert.Contains("ActiveVesselScope.Living(", ReadSource(file), StringComparison.Ordinal);
        }

        /// <summary>
        /// The game's own overload that takes a position hands on the whole distance to
        /// the sun as its direction, and answers with no figure or one in the millions.
        /// Every call has to be the one that takes an altitude and an offset.
        /// </summary>
        [Fact]
        public void TheAirOfACraftOnRailsIsNeverReadByPosition()
        {
            var calls = Regex.Matches(ReadSource("KspHost.cs"), @"\bGetFullTemperature\((?<args>[^;]*)\);");

            Assert.NotEmpty(calls);
            Assert.All(calls, call => Assert.Contains("vessel.altitude, ", call.Groups["args"].Value));
        }

        private static string ReadSource(string file)
        {
            var searched = new List<string>();
            for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            {
                var candidate = Path.Combine(dir.FullName, "mod", "Gonogo.KSP", file);
                searched.Add(candidate);
                if (File.Exists(candidate))
                {
                    return File.ReadAllText(candidate);
                }
            }
            throw new FileNotFoundException(file + " was not found, so this guard has checked nothing. Searched: " + string.Join(", ", searched));
        }
    }
}

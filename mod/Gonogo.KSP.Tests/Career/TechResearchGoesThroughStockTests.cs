using System;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Xunit;

namespace Gonogo.KSP.Tests.Career
{
    /// <summary>
    /// A console research reaches every <c>OnTechnologyResearched</c> listener
    /// with what the R&amp;D screen gives it: a real <c>RDTech</c> host, the node
    /// made available through <c>RDTech.UnlockTech</c>, and its parts bought the
    /// stock way. A life-support mod's <c>Callbacks.TechResearched</c> reads
    /// <c>data.host.techID</c>, and threw once per node while the mod fired the
    /// event with a null host.
    ///
    /// <para>Read from the source because <c>RDTech</c> is a MonoBehaviour and
    /// <c>ResearchAndDevelopment.Instance</c> is null headlessly, so neither can
    /// be entered by a test, the same reason <see cref="CareerSpendPaymentTests"/>
    /// gives.</para>
    /// </summary>
    public class TechResearchGoesThroughStockTests
    {
        private static readonly Regex NullHost = new Regex(
            @"HostTargetAction<[^>]*>\s*\(\s*null\b", RegexOptions.Compiled);

        [Fact]
        public void TheUnlockChargesThenHandsTheNodeToStock()
        {
            var body = CareerSpendPaymentTests.MethodBody(
                "KspCareerActuator.cs", "private CommandResult UnlockTech(string techId, bool commit)");

            var charge = body.IndexOf("rnd.AddScience(", StringComparison.Ordinal);
            var unlock = body.IndexOf("StockTechResearch.Unlock(rnd, node)", StringComparison.Ordinal);
            Assert.True(charge >= 0 && unlock > charge, "the science is charged before the node is unlocked");
            Assert.DoesNotContain("UnlockProtoTechNode", body, StringComparison.Ordinal);
            Assert.DoesNotContain("OnTechnologyResearched", body, StringComparison.Ordinal);
        }

        [Fact]
        public void TheStockUnlockRunsOnATechWithAHost()
        {
            var body = CareerSpendPaymentTests.MethodBody(
                Path.Combine("Career", "StockTechResearch.cs"),
                "public static void Unlock(ResearchAndDevelopment rnd, ProtoTechNode node)");

            var host = body.IndexOf("tech.host = rnd;", StringComparison.Ordinal);
            var warmup = body.IndexOf("tech.Warmup();", StringComparison.Ordinal);
            var unlock = body.IndexOf("tech.UnlockTech(updateGameState: true);", StringComparison.Ordinal);
            Assert.True(warmup >= 0, "the parts in the node are assigned before it is unlocked");
            Assert.True(host >= 0 && unlock > host && unlock > warmup, "the host and parts are set before the unlock");
        }

        [Fact]
        public void NoGameEventIsFiredWithANullHost()
        {
            Assert.Matches(NullHost, "new GameEvents.HostTargetAction<RDTech, RDTech.OperationResult>(\n    null, RDTech.OperationResult.Successful)");

            var source = Path.Combine(ModDir(), "Gonogo.KSP");
            var offenders = Directory.EnumerateFiles(source, "*.cs", SearchOption.AllDirectories)
                .Where(path => !path.Contains(Path.DirectorySeparatorChar + "obj" + Path.DirectorySeparatorChar))
                .Where(path => NullHost.IsMatch(File.ReadAllText(path)))
                .Select(path => Path.GetRelativePath(source, path))
                .ToArray();

            Assert.Empty(offenders);
        }

        private static string ModDir()
        {
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory is not null)
            {
                var mod = Path.Combine(directory.FullName, "mod");
                if (Directory.Exists(Path.Combine(mod, "Gonogo.KSP"))) return mod;
                directory = directory.Parent;
            }

            throw new InvalidOperationException("Could not locate mod/ walking up from " + AppContext.BaseDirectory);
        }
    }
}

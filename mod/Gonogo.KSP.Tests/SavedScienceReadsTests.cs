using System.Linq;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>What the saved modules of a craft on rails say of its experiments, in the shapes the game writes them.</summary>
    public class SavedScienceReadsTests
    {
        private static ConfigNode Module(params (string Node, string Subject)[] stored)
        {
            var module = new ConfigNode("MODULE");
            foreach (var (node, subject) in stored)
            {
                module.AddNode(node).AddValue("subjectID", subject);
            }
            return module;
        }

        [Fact]
        public void AModuleHoldsItsResultsAndTheOnesWaitingToBeSentInTheOrderTheGameLoadsThem()
        {
            var nodes = SavedScienceReads.StoredResults(Module(("CommsData", "waiting"), ("ScienceData", "first"), ("ScienceData", "second"), ("ACTIONS", "none")));

            Assert.Equal(new[] { "first", "second", "waiting" }, nodes.Select(n => n.GetValue("subjectID")));
        }

        [Fact]
        public void AModuleSavedWithNoResultHoldsNone()
        {
            Assert.Empty(SavedScienceReads.StoredResults(Module()));
            Assert.Empty(SavedScienceReads.StoredResults(null));
        }

        [Theory]
        [InlineData("True", false, true)]
        [InlineData("False", true, false)]
        [InlineData("nonsense", true, true)]
        [InlineData(null, false, false)]
        public void ASettingIsTheSavesOrElseTheOneThePartWasBuiltWith(string? saved, bool built, bool expected)
        {
            var module = Module();
            if (saved != null)
            {
                module.AddValue("Deployed", saved);
            }

            Assert.Equal(expected, SavedScienceReads.Flag(module, "Deployed", built));
            Assert.Equal(built, SavedScienceReads.Flag(null, "Deployed", built));
        }
    }
}

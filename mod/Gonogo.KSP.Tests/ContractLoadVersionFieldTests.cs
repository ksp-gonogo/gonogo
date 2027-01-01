using System.Reflection;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class ContractLoadVersionFieldTests
    {
        [Fact]
        public void the_game_keeps_a_text_version_field_on_its_contract_system()
        {
            var field = typeof(Contracts.ContractSystem).GetField(ContractLoad.VersionField, BindingFlags.Instance | BindingFlags.NonPublic);

            Assert.Equal(typeof(string), field?.FieldType);
        }
    }
}

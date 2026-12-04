from langchain_groq import ChatGroq

# Routing hints go through LangChain's Groq chat model.
llm = ChatGroq(model="llama-3.3-70b-versatile")


def urgency(question: str) -> str:
    return llm.invoke(f"Is this urgent? Answer yes or no: {question}").content
